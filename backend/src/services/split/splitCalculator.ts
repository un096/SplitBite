import type { ParticipantShare, SplitMode, SplitResult } from '../../types';
import { applyBps, assertPaise } from '../../utils/money';

/**
 * Deterministic bill splitter. Never uses floats for money and never lets an LLM touch the math.
 *
 * Guarantees (covered by tests/split.test.ts):
 *  - every component (delivery, platform fee, shared tax) is split so the shares sum EXACTLY to the component
 *  - leftover paise are handed out by the largest-remainder method; ties go to whoever has received the
 *    fewest extra paise so far, then to the earlier joiner, so equal splits differ by at most 1 paise
 *  - proportional mode weights by item subtotal (falls back to equal when every subtotal is 0)
 */

export interface SplitParticipantInput {
  userId: string;
  itemsSubtotalPaise: number;
  tipPaise?: number;
}

export interface FeeConfig {
  deliveryFeePaise: number;
  platformFeePaise: number;
  /** GST on (delivery + platform), shared by the group. 1800 = 18% */
  sharedTaxBps: number;
  /** GST on food, charged individually on each person's items. 500 = 5% */
  foodTaxBps: number;
}

export interface SplitInput extends FeeConfig {
  mode: SplitMode;
  /** Order matters only for tie-breaking: earlier entries (the creator first) win ties. */
  participants: SplitParticipantInput[];
}

export const MAX_SPLIT_PARTICIPANTS = 50;

function validate(input: SplitInput): void {
  assertPaise(input.deliveryFeePaise, 'deliveryFeePaise');
  assertPaise(input.platformFeePaise, 'platformFeePaise');
  for (const [k, v] of [['sharedTaxBps', input.sharedTaxBps], ['foodTaxBps', input.foodTaxBps]] as const) {
    if (!Number.isInteger(v) || v < 0 || v > 10_000) throw new RangeError(`${k} must be an integer in [0, 10000]`);
  }
  if (input.participants.length === 0) throw new RangeError('at least one participant is required');
  if (input.participants.length > MAX_SPLIT_PARTICIPANTS) throw new RangeError('too many participants');
  const seen = new Set<string>();
  for (const p of input.participants) {
    if (seen.has(p.userId)) throw new RangeError(`duplicate participant ${p.userId}`);
    seen.add(p.userId);
    assertPaise(p.itemsSubtotalPaise, 'itemsSubtotalPaise');
    assertPaise(p.tipPaise ?? 0, 'tipPaise');
  }
}

/**
 * Largest-remainder allocation of `total` paise by integer `weights`.
 * `extras` tracks how many leftover paise each index has received across components (mutated).
 */
export function allocate(total: number, weights: number[], extras: number[] = weights.map(() => 0)): number[] {
  assertPaise(total, 'total');
  const W = weights.reduce((a, b) => a + b, 0);
  const w = W === 0 ? weights.map(() => 1) : weights;
  const sumW = BigInt(W === 0 ? weights.length : W);
  const T = BigInt(total);

  const base: number[] = [];
  const frac: bigint[] = [];
  for (const wi of w) {
    const num = T * BigInt(wi);
    base.push(Number(num / sumW));
    frac.push(num % sumW);
  }
  let remainder = total - base.reduce((a, b) => a + b, 0);
  const order = w
    .map((_, i) => i)
    .sort((a, b) => {
      const fa = frac[a]!;
      const fb = frac[b]!;
      if (fa !== fb) return fa > fb ? -1 : 1;
      if (extras[a]! !== extras[b]!) return extras[a]! - extras[b]!;
      return a - b;
    });
  for (const i of order) {
    if (remainder === 0) break;
    if (w[i] === 0) continue; // zero-weight participants never absorb leftovers in proportional mode
    base[i]! += 1;
    extras[i]! += 1;
    remainder -= 1;
  }
  // Only reachable if every weight is 0, which we normalised above.
  if (remainder !== 0) throw new Error('allocation invariant violated');
  return base;
}

export function sharedFeesTotal(fees: Pick<FeeConfig, 'deliveryFeePaise' | 'platformFeePaise' | 'sharedTaxBps'>) {
  const sharedBase = fees.deliveryFeePaise + fees.platformFeePaise;
  const sharedTax = applyBps(sharedBase, fees.sharedTaxBps);
  return { sharedBase, sharedTax, total: sharedBase + sharedTax };
}

export function computeSplit(input: SplitInput): SplitResult {
  validate(input);
  const n = input.participants.length;
  const { sharedTax, total: sharedTotal } = sharedFeesTotal(input);
  const subtotals = input.participants.map((p) => p.itemsSubtotalPaise);
  const weights = input.mode === 'proportional' && subtotals.some((s) => s > 0) ? subtotals : subtotals.map(() => 1);

  const extras = input.participants.map(() => 0);
  const delivery = allocate(input.deliveryFeePaise, weights, extras);
  const platform = allocate(input.platformFeePaise, weights, extras);
  const tax = allocate(sharedTax, weights, extras);

  const shares: ParticipantShare[] = input.participants.map((p, i) => {
    const foodTax = applyBps(p.itemsSubtotalPaise, input.foodTaxBps);
    const sharedShare = delivery[i]! + platform[i]! + tax[i]!;
    const tip = p.tipPaise ?? 0;
    return {
      userId: p.userId,
      itemsSubtotalPaise: p.itemsSubtotalPaise,
      foodTaxPaise: foodTax,
      deliveryFeeSharePaise: delivery[i]!,
      platformFeeSharePaise: platform[i]!,
      sharedTaxSharePaise: tax[i]!,
      sharedFeesTotalPaise: sharedShare,
      tipPaise: tip,
      totalPaise: p.itemsSubtotalPaise + foodTax + sharedShare + tip,
      savingsPaise: sharedTotal - sharedShare,
    };
  });

  const sum = (f: (s: ParticipantShare) => number) => shares.reduce((a, s) => a + f(s), 0);
  return {
    mode: input.mode,
    participantCount: n,
    deliveryFeePaise: input.deliveryFeePaise,
    platformFeePaise: input.platformFeePaise,
    sharedTaxPaise: sharedTax,
    sharedFeesTotalPaise: sharedTotal,
    itemsTotalPaise: sum((s) => s.itemsSubtotalPaise),
    foodTaxTotalPaise: sum((s) => s.foodTaxPaise),
    tipsTotalPaise: sum((s) => s.tipPaise),
    grandTotalPaise: sum((s) => s.totalPaise),
    shares,
  };
}

/** Numbers for the live popup: "₹X per person now → ₹Y if you join". Equal-split worst case (ceil). */
export function feePreview(fees: Pick<FeeConfig, 'deliveryFeePaise' | 'platformFeePaise' | 'sharedTaxBps'>, currentCount: number) {
  if (!Number.isInteger(currentCount) || currentCount < 1) throw new RangeError('currentCount must be >= 1');
  const { total } = sharedFeesTotal(fees);
  const perPersonNow = Math.ceil(total / currentCount);
  const perPersonIfJoin = Math.ceil(total / (currentCount + 1));
  return {
    sharedFeesTotalPaise: total,
    perPersonNowPaise: perPersonNow,
    perPersonIfJoinPaise: perPersonIfJoin,
    /** vs. placing the same order alone */
    joinerSavingsPaise: total - perPersonIfJoin,
  };
}
