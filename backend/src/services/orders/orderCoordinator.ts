import type { DataLayer } from '../../data/types';
import type { GuardrailFlag, LockReport, SplitResult } from '../../types';
import { formatINR } from '../../utils/money';
import { logger } from '../../utils/logger';
import type { LlmClient } from '../ai/llmClient';
import { polishSummary, summaryFacts, templateSummary } from '../ai/lockSummary';
import type { AiObservability } from '../ai/observability';
import { evaluateLock, type LockEvaluation } from '../guardrails/orderGuardrails';
import type { OrderEvents } from './orderEvents';
import type { OrderView, OrderViews } from './orderView';

export type LockTrigger = 'timer' | 'creator';

export interface GuardrailCheck {
  name: 'minimum_order' | 'budgets' | 'duplicates' | 'quantities' | 'group_size';
  passed: boolean;
  message: string;
}

export interface OrderSummaryResult {
  orderId: string;
  status: string;
  /** true while the order is open: the checks show what would happen if it locked right now */
  preview: boolean;
  checks: GuardrailCheck[];
  flags: GuardrailFlag[];
  dropped: { userId: string; userName: string; reason: string }[];
  summary: string;
  summarySource: 'template' | 'llm';
  split: SplitResult | null;
}

/** Turns guardrail flags into the fixed checklist shown to the group. */
export function buildChecks(flags: GuardrailFlag[], participantCount: number, itemsTotalPaise: number, minOrderPaise: number): GuardrailCheck[] {
  const has = (code: GuardrailFlag['code']) => flags.filter((f) => f.code === code);
  const budget = has('BUDGET_EXCEEDED');
  const dupes = has('DUPLICATE_LINE');
  const qty = [...has('QUANTITY_OUTLIER'), ...has('SUBTOTAL_OUTLIER')];
  return [
    {
      name: 'minimum_order',
      passed: has('MIN_ORDER_NOT_MET').length === 0 && itemsTotalPaise >= minOrderPaise,
      message: `Food total ${formatINR(itemsTotalPaise)} against a ${formatINR(minOrderPaise)} minimum`,
    },
    {
      name: 'budgets',
      passed: budget.length === 0,
      message: budget.length ? budget.map((f) => f.message).join('; ') : 'Every participant stays within their spending limit',
    },
    {
      name: 'duplicates',
      passed: dupes.length === 0,
      message: dupes.length ? dupes.map((f) => f.message).join('; ') : 'No duplicate items',
    },
    {
      name: 'quantities',
      passed: qty.length === 0,
      message: qty.length ? qty.map((f) => f.message).join('; ') : 'No unusual quantities',
    },
    {
      name: 'group_size',
      passed: participantCount >= 2,
      message: participantCount >= 2 ? `${participantCount} people share the delivery fee` : 'Only one person: no fee sharing',
    },
  ];
}

export interface CoordinatorDeps {
  data: DataLayer;
  events: OrderEvents;
  views: OrderViews;
  llm: LlmClient;
  observability: AiObservability;
  summaryTimeoutMs: number;
  summaryEnabled: boolean;
  now?: () => Date;
}

/**
 * Agentic order coordinator. When a join window closes (or the creator locks early) it:
 *   1. takes the order's exclusive lock (row lock / mutex) and re-checks status => idempotent
 *   2. runs deterministic guardrails: budgets (drop + re-split to a fixed point), min order value, outliers
 *   3. commits locked/failed + a template summary + a full lock report, then releases the lock
 *   4. OUTSIDE the lock, optionally asks the LLM for a friendlier summary that must pass a number-grounding
 *      check; the slow network call never holds the row lock.
 */
export class OrderCoordinator {
  constructor(private deps: CoordinatorDeps) {}

  private now() {
    return this.deps.now ? this.deps.now() : new Date();
  }

  async lock(orderId: string, trigger: LockTrigger, opts: { awaitSummary?: boolean } = {}): Promise<OrderView | null> {
    const { data, views, events } = this.deps;
    const existing = await data.orders.get(orderId);
    if (!existing || existing.status !== 'open') return null;
    const ctx = await views.context(existing);
    const now = this.now();

    const evaluation = await data.orders.withOrderLock(orderId, async (tx): Promise<LockEvaluation | null> => {
      const order = tx.order;
      if (order.status !== 'open') return null; // someone else already locked/cancelled it
      if (trigger === 'timer' && order.expiresAt.getTime() > now.getTime()) return null; // window was extended / clock skew

      const result = evaluateLock({
        restaurant: ctx.restaurant,
        fees: ctx.fees,
        mode: order.splitMode,
        creatorId: order.creatorId,
        participants: [...tx.participants],
      });

      if (result.ok) {
        for (const d of result.dropped) await tx.removeParticipant(d.userId);
        // Settlement: everyone owes the creator (who pays the restaurant) their exact share.
        const names = new Map(result.kept.map((p) => [p.userId, p.userName]));
        await tx.createSettlements(
          result.split!.shares.map((share) => ({
            orderId,
            userId: share.userId,
            userName: names.get(share.userId) ?? 'Student',
            payeeId: order.creatorId,
            amountPaise: share.totalPaise,
            savingsPaise: share.savingsPaise,
            status: share.userId === order.creatorId ? 'PAID' : 'PENDING',
            markedBy: share.userId === order.creatorId ? order.creatorId : null,
          })),
        );
      }
      const summary = result.ok
        ? templateSummary(summaryFacts(ctx.restaurant.name, result.split!))
        : `Order not placed: ${result.reason}.`;
      const report: LockReport = {
        outcome: result.ok ? 'locked' : 'failed',
        reason: result.reason,
        droppedParticipants: result.dropped,
        flags: result.flags,
        split: result.split,
        summarySource: 'template',
        evaluatedAt: now.toISOString(),
      };
      const totalSavingsPaise = result.ok ? result.split!.shares.reduce((a, sh) => a + sh.savingsPaise, 0) : 0;
      await tx.setStatus(result.ok ? 'locked' : 'failed', { lockedAt: now, summary, lockReport: report, totalSavingsPaise });
      return result;
    });
    if (!evaluation) return null;

    const locked = await data.orders.get(orderId);
    if (!locked) return null;
    const view = await views.view(locked, null);
    events.emit('closed', { order: view });
    logger.info({ orderId, trigger, outcome: view.status, participants: view.participantCount }, 'order lock evaluated');

    if (evaluation.ok && evaluation.split && this.deps.summaryEnabled && this.deps.llm.enabled) {
      const job = this.polish(orderId, summaryFacts(ctx.restaurant.name, evaluation.split));
      if (opts.awaitSummary) await job;
      else void job;
    }
    return view;
  }

  /**
   * POST /api/ai/order-summary. For a locked order: the stored lock report. For an open order: a dry run
   * of the same guardrails (no writes) so the group sees problems before the timer ends.
   */
  async orderSummary(orderId: string, opts: { polish?: boolean } = {}): Promise<OrderSummaryResult | null> {
    const order = await this.deps.data.orders.get(orderId);
    if (!order) return null;
    const ctx = await this.deps.views.context(order);

    if (order.status === 'open') {
      const ev = evaluateLock({
        restaurant: ctx.restaurant,
        fees: ctx.fees,
        mode: order.splitMode,
        creatorId: order.creatorId,
        participants: order.participants,
      });
      const itemsTotal = order.participants.reduce((a, p) => a + p.itemsSubtotalPaise, 0);
      let summary = ev.ok ? templateSummary(summaryFacts(ctx.restaurant.name, ev.split!)) : `If the order locked now it would not be placed: ${ev.reason}.`;
      let source: 'template' | 'llm' = 'template';
      if (ev.ok && opts.polish && this.deps.llm.enabled) {
        const res = await polishSummary(
          { llm: this.deps.llm, observability: this.deps.observability, timeoutMs: this.deps.summaryTimeoutMs },
          summaryFacts(ctx.restaurant.name, ev.split!),
        );
        summary = res.text;
        source = res.source;
      }
      return {
        orderId,
        status: order.status,
        preview: true,
        checks: buildChecks(ev.flags, ev.kept.length, itemsTotal, ctx.restaurant.minOrderPaise),
        flags: ev.flags,
        dropped: ev.dropped,
        summary,
        summarySource: source,
        split: ev.split,
      };
    }

    const report = order.lockReport;
    const itemsTotal = report?.split?.itemsTotalPaise ?? order.participants.reduce((a, p) => a + p.itemsSubtotalPaise, 0);
    return {
      orderId,
      status: order.status,
      preview: false,
      checks: buildChecks(report?.flags ?? [], order.participants.length, itemsTotal, ctx.restaurant.minOrderPaise),
      flags: report?.flags ?? [],
      dropped: report?.droppedParticipants ?? [],
      summary: order.summary ?? '',
      summarySource: report?.summarySource ?? 'template',
      split: report?.split ?? null,
    };
  }

  private async polish(orderId: string, facts: ReturnType<typeof summaryFacts>) {
    try {
      const res = await polishSummary(
        { llm: this.deps.llm, observability: this.deps.observability, timeoutMs: this.deps.summaryTimeoutMs },
        facts,
      );
      if (res.source !== 'llm') return;
      await this.deps.data.orders.updateSummary(orderId, res.text, 'llm');
      this.deps.events.emit('summary', { orderId, summary: res.text, source: 'llm', serverNow: Date.now() });
    } catch (err) {
      logger.warn({ err, orderId }, 'summary polish failed; keeping template');
    }
  }
}
