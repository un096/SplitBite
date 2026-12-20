import { z } from 'zod';
import type { MenuItem } from '../../types';
import { rupeesToPaise } from '../../utils/money';
import { sanitizeUserText, stripCodeFences } from '../guardrails/textGuardrails';
import { heuristicParse } from './heuristicParser';
import { LlmError, type LlmClient, type LlmResponse } from './llmClient';
import { matchMenuItem } from './menuMatcher';
import type { AiObservability } from './observability';
import { buildParseOrderUserPrompt, PARSE_ORDER_SYSTEM } from './prompts';

/**
 * Contract the LLM must satisfy. Anything else => schema_valid=false and deterministic fallback.
 * Models sometimes write "quantity" instead of "qty"; that key is accepted, but the value must
 * still be an integer 1-20 (a string "2" is rejected). Any "price" the model invents is ignored.
 */
const LlmItemSchema = z.preprocess(
  (v) => (v && typeof v === 'object' && !('qty' in v) && 'quantity' in v ? { ...v, qty: (v as { quantity: unknown }).quantity } : v),
  z.object({
    menu_item_id: z.string().max(64).nullish(),
    name: z.string().trim().min(1).max(80),
    qty: z.number().int().min(1).max(20),
  }),
);

export const LlmParsedOrderSchema = z.object({
  items: z.array(LlmItemSchema).max(15),
  max_budget: z.number().positive().max(100_000).nullish(),
  dietary_tags: z.array(z.string().trim().toLowerCase().min(1).max(30)).max(10).default([]),
  notes: z.string().max(280).nullish(),
});
export type LlmParsedOrder = z.infer<typeof LlmParsedOrderSchema>;

export type ParseStatus = 'ok' | 'needs_review' | 'fallback';
export type FallbackReason =
  | 'llm_disabled'
  | 'timeout'
  | 'rate_limited'
  | 'llm_error'
  | 'invalid_json'
  | 'schema_invalid'
  | 'no_valid_items';

/** One grounded line. `price` and `line_total` are integer paise read from the menu, never from the model. */
export interface ParsedItem {
  menu_item_id: string;
  name: string;
  qty: number;
  price: number;
  line_total: number;
  confidence: number;
}

/** Response of POST /api/ai/parse-order. All money fields are integer paise. */
export interface ParseOrderResult {
  status: ParseStatus;
  source: 'llm' | 'heuristic';
  items: ParsedItem[];
  /** Items the model produced that are not on the menu (hallucinations) or are ambiguous */
  unmatched: { text: string; reason: 'not_on_menu' | 'ambiguous'; candidates?: string[] }[];
  max_budget: number | null;
  dietary_tags: string[];
  notes: string | null;
  subtotal: number;
  within_budget: boolean | null;
  warnings: string[];
  fallback_reason: FallbackReason | null;
  meta: { model: string; latency_ms: number; schema_valid: boolean; ai_event_id: string | null };
}

export interface ParseOrderDeps {
  llm: LlmClient;
  observability: AiObservability;
  timeoutMs: number;
}

function buildItems(menu: MenuItem[], raw: { name: string; menuItemId?: string | null; quantity: number }[]) {
  const merged = new Map<string, ParsedItem>();
  const unmatched: ParseOrderResult['unmatched'] = [];
  const warnings: string[] = [];
  for (const r of raw) {
    const match = matchMenuItem(menu, r.name, r.menuItemId);
    if (match.kind === 'none') {
      unmatched.push({ text: r.name, reason: 'not_on_menu' });
      continue;
    }
    if (match.kind === 'ambiguous') {
      unmatched.push({ text: r.name, reason: 'ambiguous', candidates: match.candidates.map((c) => c.name) });
      continue;
    }
    if (r.menuItemId && match.via === 'name') warnings.push(`Ignored unknown menu id "${r.menuItemId}" for "${r.name}"`);
    const prev = merged.get(match.item.id);
    if (prev) warnings.push(`Merged duplicate "${match.item.name}"`);
    const qty = Math.min(20, (prev?.qty ?? 0) + r.quantity);
    merged.set(match.item.id, {
      menu_item_id: match.item.id,
      name: match.item.name,
      qty,
      price: match.item.pricePaise, // price always from the menu, never from the model
      line_total: match.item.pricePaise * qty,
      confidence: Math.min(prev?.confidence ?? 1, match.confidence),
    });
  }
  return { items: [...merged.values()], unmatched, warnings };
}

function dietaryConflicts(items: ParsedItem[], menu: MenuItem[], tags: string[]): string[] {
  if (!tags.includes('veg') && !tags.includes('jain')) return [];
  const byId = new Map(menu.map((m) => [m.id, m]));
  return items.filter((i) => byId.get(i.menu_item_id)?.isVeg === false).map((i) => `"${i.name}" is non-veg but you asked for veg`);
}

function finalize(
  menu: MenuItem[],
  parts: {
    raw: { name: string; menuItemId?: string | null; quantity: number }[];
    maxBudgetRupees: number | null | undefined;
    dietaryTags: string[];
    notes: string | null;
    source: 'llm' | 'heuristic';
    fallbackReason: FallbackReason | null;
  },
): Omit<ParseOrderResult, 'meta'> {
  const { items, unmatched, warnings } = buildItems(menu, parts.raw);
  warnings.push(...dietaryConflicts(items, menu, parts.dietaryTags));
  const subtotal = items.reduce((a, i) => a + i.line_total, 0);
  const maxBudgetPaise = parts.maxBudgetRupees != null ? rupeesToPaise(parts.maxBudgetRupees) : null;
  const withinBudget = maxBudgetPaise == null ? null : subtotal <= maxBudgetPaise;
  if (withinBudget === false) warnings.push('Items alone exceed your budget');

  let status: ParseStatus;
  let fallbackReason = parts.fallbackReason;
  if (parts.source === 'heuristic') status = 'fallback';
  else if (items.length === 0) {
    status = 'fallback';
    fallbackReason = 'no_valid_items';
  } else if (unmatched.length > 0 || withinBudget === false || warnings.some((w) => w.includes('non-veg'))) {
    status = 'needs_review';
  } else status = 'ok';

  return {
    status,
    source: parts.source,
    items,
    unmatched,
    max_budget: maxBudgetPaise,
    dietary_tags: [...new Set(parts.dietaryTags)],
    notes: parts.notes,
    subtotal,
    within_budget: withinBudget,
    warnings,
    fallback_reason: fallbackReason,
  };
}

/**
 * Natural-language order agent:
 *   sanitize -> LLM (JSON mode, hard timeout) -> JSON.parse -> Zod -> ground every item against the menu
 *   -> deterministic pricing. Any failure falls back to the heuristic parser + manual picker.
 * Every call writes one ai_events row.
 */
export async function parseOrder(
  deps: ParseOrderDeps,
  input: { text: string; menu: MenuItem[]; userId: string | null },
): Promise<ParseOrderResult> {
  const text = sanitizeUserText(input.text);
  const started = performance.now();
  let llmRes: LlmResponse | null = null;
  let schemaValid = false;
  let fallbackReason: FallbackReason | null = null;
  let parsed: LlmParsedOrder | null = null;
  let errorDetail: string | null = null;

  try {
    llmRes = await deps.llm.complete({
      system: PARSE_ORDER_SYSTEM,
      user: buildParseOrderUserPrompt(input.menu, text),
      timeoutMs: deps.timeoutMs,
      json: true,
    });
    let json: unknown;
    try {
      json = JSON.parse(stripCodeFences(llmRes.content));
    } catch {
      fallbackReason = 'invalid_json';
    }
    if (!fallbackReason) {
      const result = LlmParsedOrderSchema.safeParse(json);
      if (result.success) {
        schemaValid = true;
        parsed = result.data;
      } else {
        fallbackReason = 'schema_invalid';
        errorDetail = result.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      }
    }
  } catch (err) {
    fallbackReason = err instanceof LlmError ? err.reason : 'llm_error';
    errorDetail = err instanceof Error ? err.message : String(err);
  }

  let body: Omit<ParseOrderResult, 'meta'>;
  if (parsed) {
    body = finalize(input.menu, {
      raw: parsed.items.map((i) => ({ name: i.name, menuItemId: i.menu_item_id, quantity: i.qty })),
      maxBudgetRupees: parsed.max_budget,
      dietaryTags: parsed.dietary_tags,
      notes: parsed.notes ?? null,
      source: 'llm',
      fallbackReason: null,
    });
    if (body.status === 'fallback') fallbackReason = body.fallback_reason;
  } else {
    const h = heuristicParse(text, input.menu);
    body = finalize(input.menu, {
      raw: h.items.map((i) => ({ name: i.name, menuItemId: i.menuItemId, quantity: i.quantity })),
      maxBudgetRupees: h.maxBudgetRupees,
      dietaryTags: h.dietaryTags,
      notes: null,
      source: 'heuristic',
      fallbackReason,
    });
  }

  const latencyMs = llmRes?.latencyMs ?? Math.round(performance.now() - started);
  const hallucinated = body.unmatched.filter((u) => u.reason === 'not_on_menu').length;
  const event = await deps.observability.record({
    feature: 'parse_order',
    model: llmRes?.model ?? deps.llm.model,
    latencyMs,
    promptTokens: llmRes?.promptTokens ?? null,
    completionTokens: llmRes?.completionTokens ?? null,
    schemaValid,
    fallbackTriggered: body.status === 'fallback',
    errorReason: fallbackReason
      ? `${fallbackReason}${errorDetail ? `: ${errorDetail}` : ''}`.slice(0, 300)
      : hallucinated
        ? `hallucinated_items: ${hallucinated}`
        : null,
    userId: input.userId,
  });

  return {
    ...body,
    meta: { model: llmRes?.model ?? deps.llm.model, latency_ms: latencyMs, schema_valid: schemaValid, ai_event_id: event?.id ?? null },
  };
}
