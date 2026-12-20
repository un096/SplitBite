import type { GuardrailFlag, Participant, Restaurant, SplitMode, SplitResult } from '../../types';
import { formatINR } from '../../utils/money';
import { computeSplit, type FeeConfig } from '../split/splitCalculator';

export const QUANTITY_OUTLIER_THRESHOLD = 8;
export const SUBTOTAL_OUTLIER_FACTOR = 3;
export const SUBTOTAL_OUTLIER_MIN_PAISE = 100_000; // ₹1000 — don't flag a ₹300 order as an "outlier"

/** Non-blocking anomaly flags shown to the group before checkout. */
export function detectItemAnomalies(participants: Participant[]): GuardrailFlag[] {
  const flags: GuardrailFlag[] = [];
  for (const p of participants) {
    const seen = new Set<string>();
    for (const line of p.items) {
      if (seen.has(line.menuItemId)) {
        flags.push({ code: 'DUPLICATE_LINE', severity: 'warn', userId: p.userId, message: `${p.userName} listed "${line.name}" more than once` });
      }
      seen.add(line.menuItemId);
      if (line.quantity > QUANTITY_OUTLIER_THRESHOLD) {
        flags.push({ code: 'QUANTITY_OUTLIER', severity: 'warn', userId: p.userId, message: `${p.userName} ordered ${line.quantity}× "${line.name}"` });
      }
    }
  }
  if (participants.length >= 3) {
    for (const p of participants) {
      const others = participants.filter((o) => o.userId !== p.userId).map((o) => o.itemsSubtotalPaise).sort((a, b) => a - b);
      const mid = Math.floor(others.length / 2);
      const median = others.length % 2 ? others[mid]! : Math.round((others[mid - 1]! + others[mid]!) / 2);
      if (p.itemsSubtotalPaise >= SUBTOTAL_OUTLIER_MIN_PAISE && p.itemsSubtotalPaise > SUBTOTAL_OUTLIER_FACTOR * median) {
        flags.push({
          code: 'SUBTOTAL_OUTLIER', severity: 'warn', userId: p.userId,
          message: `${p.userName}'s items (${formatINR(p.itemsSubtotalPaise)}) are over ${SUBTOTAL_OUTLIER_FACTOR}× the group median`,
        });
      }
    }
  }
  return flags;
}

export interface LockEvaluationInput {
  restaurant: Pick<Restaurant, 'minOrderPaise' | 'name'>;
  fees: FeeConfig;
  mode: SplitMode;
  creatorId: string;
  /** In join order, creator first */
  participants: Participant[];
}

export interface LockEvaluation {
  ok: boolean;
  reason: string | null;
  kept: Participant[];
  dropped: { userId: string; userName: string; reason: string }[];
  flags: GuardrailFlag[];
  split: SplitResult | null;
}

/**
 * Deterministic pre-lock guardrails, run by the order coordinator when the timer expires:
 *  1. flag duplicate / outlier items (warn only)
 *  2. respect every participant's max budget: anyone whose final total exceeds it is dropped and the
 *     split is recomputed (dropping raises everyone else's share, so iterate to a fixed point)
 *  3. restaurant minimum order value must still be met
 */
export function evaluateLock(input: LockEvaluationInput): LockEvaluation {
  const flags = detectItemAnomalies(input.participants);
  const dropped: LockEvaluation['dropped'] = [];
  let kept = [...input.participants];
  let split: SplitResult | null = null;

  for (let round = 0; round <= input.participants.length; round++) {
    if (kept.length === 0) break;
    split = computeSplit({
      ...input.fees,
      mode: input.mode,
      participants: kept.map((p) => ({ userId: p.userId, itemsSubtotalPaise: p.itemsSubtotalPaise, tipPaise: p.tipPaise })),
    });
    const totals = new Map(split.shares.map((s) => [s.userId, s.totalPaise]));
    const over = kept.filter((p) => p.maxBudgetPaise != null && totals.get(p.userId)! > p.maxBudgetPaise);
    if (over.length === 0) break;
    for (const p of over) {
      const reason = `final total ${formatINR(totals.get(p.userId)!)} exceeds budget ${formatINR(p.maxBudgetPaise!)}`;
      dropped.push({ userId: p.userId, userName: p.userName, reason });
      flags.push({ code: 'BUDGET_EXCEEDED', severity: 'block', userId: p.userId, message: `${p.userName}: ${reason}` });
    }
    const overIds = new Set(over.map((p) => p.userId));
    kept = kept.filter((p) => !overIds.has(p.userId));
    split = null;
  }

  const fail = (reason: string): LockEvaluation => ({ ok: false, reason, kept, dropped, flags, split: null });

  if (kept.length === 0 || !split) return fail('No participants left within budget');
  if (!kept.some((p) => p.userId === input.creatorId)) return fail("The order creator's budget can't be met");
  if (split.itemsTotalPaise < input.restaurant.minOrderPaise) {
    flags.push({
      code: 'MIN_ORDER_NOT_MET', severity: 'block',
      message: `Items total ${formatINR(split.itemsTotalPaise)} is below ${input.restaurant.name}'s minimum of ${formatINR(input.restaurant.minOrderPaise)}`,
    });
    return fail('Minimum order value not met');
  }
  if (kept.length === 1) {
    flags.push({ code: 'SOLO_ORDER', severity: 'info', message: 'Nobody else joined: the full delivery fee applies' });
  }
  return { ok: true, reason: null, kept, dropped, flags, split };
}
