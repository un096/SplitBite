import { formatClock, hourOfDayInTz } from '../../utils/time';

/**
 * Join-likelihood model ("heuristic-binomial-v1"): explainable, deterministic, cheap to run on every keystroke.
 *
 *   p_user(w) = conversion(hour, popularity) * (1 - e^(-w / tau))   chance one online neighbour joins within w minutes
 *   N ~ Binomial(onlineNeighbours, p_user)                              number of people who join
 *
 * Block history (last 14 days of locked orders) is blended in with Bayesian shrinkage, so a block with
 * real data drifts away from the prior and a new block behaves like the campus average.
 */
export const PREDICTOR_MODEL = 'heuristic-binomial-v1';

const TAU_MIN = 4; // attention decay: most joins land within the first few minutes of a popup
const PEAK_CONVERSION = 0.22;
const PRIOR_STRENGTH = 10; // pseudo-orders for shrinkage
const TARGET_GROUP_OF_3 = 0.6;
const TARGET_ANY_JOIN = 0.6;

const PEAKS = [
  { hour: 13.25, width: 1.1, weight: 0.65, label: 'lunch peak' },
  { hour: 20.75, width: 1.2, weight: 0.85, label: 'dinner peak' },
  { hour: 23.25, width: 1.0, weight: 1.0, label: 'late-night hostel peak' },
];
const FLOOR = 0.06;

const circularDist = (a: number, b: number) => {
  const d = Math.abs(a - b) % 24;
  return Math.min(d, 24 - d);
};

/** Relative ordering demand by hour (0..1). */
export function demandCurve(hour: number): number {
  let v = FLOOR;
  for (const p of PEAKS) v += p.weight * Math.exp(-(circularDist(hour, p.hour) ** 2) / (2 * p.width ** 2));
  return Math.min(1, v);
}

export function peakLabel(hour: number): string {
  const d = demandCurve(hour);
  if (d < 0.35) return 'quiet hours';
  const nearest = [...PEAKS].sort((a, b) => circularDist(hour, a.hour) - circularDist(hour, b.hour))[0]!;
  return d >= 0.7 ? nearest.label : `near ${nearest.label}`;
}

/** P(N >= k) for N ~ Binomial(n, p) */
export function binomialAtLeast(n: number, p: number, k: number): number {
  if (k <= 0) return 1;
  if (n < k || p <= 0) return 0;
  if (p >= 1) return 1;
  let term = (1 - p) ** n; // P(N=0)
  let cdf = term;
  for (let i = 1; i < k; i++) {
    term = (term * (n - i + 1) * p) / (i * (1 - p));
    cdf += term;
  }
  return Math.max(0, Math.min(1, 1 - cdf));
}

export interface PredictInput {
  now: Date;
  timeZone: string;
  /** online users near the order, excluding the creator */
  onlineNeighbours: number;
  restaurantPopularity: number;
  /** if set, probabilities are reported for this window; otherwise for the recommended one */
  windowMin?: number;
  minWindowMin: number;
  maxWindowMin: number;
  history?: { orders: number; joiners: number };
}

export interface Prediction {
  model: string;
  hourLocal: number;
  peakLabel: string;
  demand: number;
  onlineNeighbours: number;
  windowMin: number;
  recommendedWindowMin: number;
  joinProbabilityPct: number;
  groupOf3ProbabilityPct: number;
  expectedJoiners: number;
  rationale: string;
  hourly: { hour: number; joinProbabilityPct: number }[];
}

export function perUserJoinProb(hour: number, popularity: number, windowMin: number, historyBlend = 1): number {
  const popFactor = 0.5 + Math.max(0, Math.min(1, popularity));
  const conversion = Math.min(0.6, PEAK_CONVERSION * demandCurve(hour) * popFactor * historyBlend);
  return conversion * (1 - Math.exp(-windowMin / TAU_MIN));
}

const pct = (x: number) => Math.round(x * 100);

export function predictJoin(input: PredictInput): Prediction {
  const hour = hourOfDayInTz(input.now, input.timeZone);
  const n = Math.max(0, Math.floor(input.onlineNeighbours));
  const refWindow = (input.minWindowMin + input.maxWindowMin) / 2;

  // Shrink observed joiners-per-order towards the model's own expectation at a reference window.
  let blend = 1;
  if (input.history && input.history.orders > 0 && n > 0) {
    const modelExpected = n * perUserJoinProb(hour, input.restaurantPopularity, refWindow);
    const observed = input.history.joiners / input.history.orders;
    const blended = (input.history.orders * observed + PRIOR_STRENGTH * modelExpected) / (input.history.orders + PRIOR_STRENGTH);
    blend = modelExpected > 0 ? Math.max(0.25, Math.min(3, blended / modelExpected)) : 1;
  }

  const evalWindow = (w: number) => {
    const p = perUserJoinProb(hour, input.restaurantPopularity, w, blend);
    return { w, p, any: binomialAtLeast(n, p, 1), group3: binomialAtLeast(n, p, 2), expected: n * p };
  };

  const windows: ReturnType<typeof evalWindow>[] = [];
  for (let w = input.minWindowMin; w <= input.maxWindowMin; w++) windows.push(evalWindow(w));
  const recommended =
    (n === 0 ? windows[0] : undefined) ?? // nobody around: don't make the creator wait
    windows.find((x) => x.group3 >= TARGET_GROUP_OF_3) ??
    windows.find((x) => x.any >= TARGET_ANY_JOIN) ??
    windows[windows.length - 1]!;

  const chosenWindow = input.windowMin
    ? Math.min(input.maxWindowMin, Math.max(input.minWindowMin, Math.round(input.windowMin)))
    : recommended.w;
  const chosen = evalWindow(chosenWindow);

  const label = peakLabel(hour);
  const clock = formatClock(hour);
  let rationale: string;
  if (n === 0) rationale = `${clock}, ${label}: nobody nearby is online right now; keep a short ${recommended.w}-min window.`;
  else if (recommended.group3 >= TARGET_GROUP_OF_3)
    rationale = `${clock} ${label}: set a ${recommended.w}-min timer, ${pct(recommended.group3)}% chance 3+ people end up in the order.`;
  else if (recommended.any >= TARGET_ANY_JOIN)
    rationale = `${clock} ${label}: a ${recommended.w}-min timer gives a ${pct(recommended.any)}% chance at least one neighbour joins.`;
  else rationale = `${clock} ${label}: few joiners expected; use the full ${recommended.w}-min window to maximise your chances.`;

  const hourly = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    joinProbabilityPct: pct(binomialAtLeast(n, perUserJoinProb(h, input.restaurantPopularity, chosenWindow, blend), 1)),
  }));

  return {
    model: PREDICTOR_MODEL,
    hourLocal: Math.round(hour * 100) / 100,
    peakLabel: label,
    demand: Math.round(demandCurve(hour) * 100) / 100,
    onlineNeighbours: n,
    windowMin: chosenWindow,
    recommendedWindowMin: recommended.w,
    joinProbabilityPct: pct(chosen.any),
    groupOf3ProbabilityPct: pct(chosen.group3),
    expectedJoiners: Math.round(chosen.expected * 10) / 10,
    rationale,
    hourly,
  };
}
