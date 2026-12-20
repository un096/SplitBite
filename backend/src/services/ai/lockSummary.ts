import { z } from 'zod';
import type { SplitResult } from '../../types';
import { formatINR } from '../../utils/money';
import { extractNumbers, stripCodeFences, verifyNumbersGrounded } from '../guardrails/textGuardrails';
import { LlmError, type LlmClient } from './llmClient';
import type { AiObservability } from './observability';
import { buildLockSummaryUserPrompt, LOCK_SUMMARY_SYSTEM } from './prompts';

export interface SummaryFacts {
  restaurant: string;
  students: number;
  shared_fees_total: string;
  per_person_fee: string;
  saved_per_person: string;
  split_mode: string;
}

export function summaryFacts(restaurantName: string, split: SplitResult): SummaryFacts {
  const maxShare = Math.max(...split.shares.map((s) => s.sharedFeesTotalPaise));
  const minSavings = Math.min(...split.shares.map((s) => s.savingsPaise));
  return {
    restaurant: restaurantName,
    students: split.participantCount,
    shared_fees_total: formatINR(split.sharedFeesTotalPaise),
    per_person_fee: formatINR(maxShare),
    saved_per_person: formatINR(minSavings),
    split_mode: split.mode,
  };
}

/** Deterministic message; always available, used whenever the LLM is off, slow, or ungrounded. */
export function templateSummary(f: SummaryFacts): string {
  if (f.students === 1) {
    return `Order locked from ${f.restaurant}. Only you this time, so the full ${f.shared_fees_total} in delivery & platform fees applies.`;
  }
  const how = f.split_mode === 'equal' ? `split ${f.students} ways (${f.per_person_fee} each)` : `split by order size (at most ${f.per_person_fee} each)`;
  return `Order locked with ${f.students} students from ${f.restaurant}. Delivery & platform fees of ${f.shared_fees_total} ${how}. You saved at least ${f.saved_per_person} each!`;
}

const SummarySchema = z.object({ message: z.string().trim().min(10).max(220) });

/**
 * Optional LLM polish for the lock message. The output must pass a grounding check: every number in it
 * has to be one of the deterministic facts. Otherwise the template is used. Never blocks the lock.
 */
export async function polishSummary(
  deps: { llm: LlmClient; observability: AiObservability; timeoutMs: number },
  facts: SummaryFacts,
): Promise<{ text: string; source: 'llm' | 'template' }> {
  const template = templateSummary(facts);
  if (!deps.llm.enabled) return { text: template, source: 'template' };

  const started = performance.now();
  let errorReason: string | null = null;
  let schemaValid = false;
  let model = deps.llm.model;
  let promptTokens: number | null = null;
  let completionTokens: number | null = null;
  let text: string | null = null;

  try {
    const res = await deps.llm.complete({
      system: LOCK_SUMMARY_SYSTEM,
      user: buildLockSummaryUserPrompt(facts as unknown as Record<string, string | number>),
      timeoutMs: deps.timeoutMs,
      json: true,
      temperature: 0.4,
    });
    model = res.model;
    promptTokens = res.promptTokens;
    completionTokens = res.completionTokens;
    const parsed = SummarySchema.safeParse(JSON.parse(stripCodeFences(res.content)));
    if (!parsed.success) errorReason = 'schema_invalid';
    else {
      schemaValid = true;
      const allowed = Object.values(facts).flatMap((v) => (typeof v === 'number' ? [v] : extractNumbers(v)));
      const grounding = verifyNumbersGrounded(parsed.data.message, allowed);
      if (grounding.ok) text = parsed.data.message;
      else errorReason = `ungrounded_numbers: ${grounding.ungrounded.join(', ')}`;
    }
  } catch (err) {
    errorReason = err instanceof LlmError ? err.reason : err instanceof SyntaxError ? 'invalid_json' : 'llm_error';
  }

  await deps.observability.record({
    feature: 'lock_summary',
    model,
    latencyMs: Math.round(performance.now() - started),
    promptTokens,
    completionTokens,
    schemaValid,
    fallbackTriggered: text === null,
    errorReason,
    userId: null,
  });
  return text ? { text, source: 'llm' } : { text: template, source: 'template' };
}
