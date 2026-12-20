import { binomialAtLeast, demandCurve, predictJoin, type PredictInput } from '../src/services/ai/joinPredictor';

// 9:30 PM and 4:00 AM IST expressed in UTC
const NINE_THIRTY_PM_IST = new Date('2026-12-19T16:00:00Z');
const FOUR_AM_IST = new Date('2026-12-18T22:30:00Z');

const input = (patch: Partial<PredictInput> = {}): PredictInput => ({
  now: NINE_THIRTY_PM_IST,
  timeZone: 'Asia/Kolkata',
  onlineNeighbours: 12,
  restaurantPopularity: 0.8,
  minWindowMin: 3,
  maxWindowMin: 10,
  ...patch,
});

describe('join predictor', () => {
  it('reads the local hour in the configured time zone', () => {
    expect(predictJoin(input()).hourLocal).toBe(21.5);
  });

  it('peak hours beat 4 AM', () => {
    expect(demandCurve(21.5)).toBeGreaterThan(demandCurve(4) * 3);
    const peak = predictJoin(input({ windowMin: 5 }));
    const dead = predictJoin(input({ now: FOUR_AM_IST, windowMin: 5 }));
    expect(peak.joinProbabilityPct).toBeGreaterThan(dead.joinProbabilityPct);
  });

  it('is monotonic in online neighbours and window length', () => {
    const few = predictJoin(input({ onlineNeighbours: 2, windowMin: 5 }));
    const many = predictJoin(input({ onlineNeighbours: 30, windowMin: 5 }));
    expect(many.joinProbabilityPct).toBeGreaterThanOrEqual(few.joinProbabilityPct);
    const short = predictJoin(input({ windowMin: 3 }));
    const long = predictJoin(input({ windowMin: 10 }));
    expect(long.joinProbabilityPct).toBeGreaterThanOrEqual(short.joinProbabilityPct);
  });

  it('recommends the shortest window that likely gets a group of 3 at peak', () => {
    const p = predictJoin(input());
    expect(p.recommendedWindowMin).toBeGreaterThanOrEqual(3);
    expect(p.recommendedWindowMin).toBeLessThanOrEqual(10);
    expect(p.groupOf3ProbabilityPct).toBeGreaterThanOrEqual(60);
    expect(p.rationale).toMatch(/^9:30 PM .*set a \d+-min timer/);
  });

  it('with nobody online: 0% and the shortest window', () => {
    const p = predictJoin(input({ onlineNeighbours: 0 }));
    expect(p.joinProbabilityPct).toBe(0);
    expect(p.recommendedWindowMin).toBe(3);
  });

  it('block history shifts the estimate (shrinkage towards observed rates)', () => {
    const cold = predictJoin(input({ onlineNeighbours: 4, windowMin: 5, history: { orders: 40, joiners: 0 } }));
    const hot = predictJoin(input({ onlineNeighbours: 4, windowMin: 5, history: { orders: 40, joiners: 160 } }));
    expect(hot.joinProbabilityPct).toBeGreaterThan(cold.joinProbabilityPct);
  });

  it('returns a 24-hour curve for the insights chart', () => {
    expect(predictJoin(input()).hourly).toHaveLength(24);
  });
});

describe('binomialAtLeast', () => {
  it('matches closed forms', () => {
    expect(binomialAtLeast(2, 0.5, 1)).toBeCloseTo(0.75);
    expect(binomialAtLeast(3, 0.5, 2)).toBeCloseTo(0.5);
    expect(binomialAtLeast(5, 0, 1)).toBe(0);
    expect(binomialAtLeast(1, 0.9, 2)).toBe(0);
  });
});
