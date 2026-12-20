import { allocate, computeSplit, feePreview, type SplitInput } from '../src/services/split/splitCalculator';

const base: Omit<SplitInput, 'participants'> = {
  deliveryFeePaise: 6000,
  platformFeePaise: 1000,
  sharedTaxBps: 1800,
  foodTaxBps: 500,
  mode: 'equal',
};
const people = (n: number, subtotal = 20000) =>
  Array.from({ length: n }, (_, i) => ({ userId: `u${i + 1}`, itemsSubtotalPaise: subtotal }));

function assertInvariants(input: SplitInput) {
  const r = computeSplit(input);
  const sum = (k: keyof (typeof r.shares)[number]) => r.shares.reduce((a, s) => a + (s[k] as number), 0);
  expect(sum('deliveryFeeSharePaise')).toBe(input.deliveryFeePaise);
  expect(sum('platformFeeSharePaise')).toBe(input.platformFeePaise);
  expect(sum('sharedTaxSharePaise')).toBe(r.sharedTaxPaise);
  expect(sum('sharedFeesTotalPaise')).toBe(r.sharedFeesTotalPaise);
  expect(sum('totalPaise')).toBe(r.grandTotalPaise);
  expect(r.grandTotalPaise).toBe(r.itemsTotalPaise + r.foodTaxTotalPaise + r.sharedFeesTotalPaise + r.tipsTotalPaise);
  for (const s of r.shares) {
    expect(Number.isInteger(s.totalPaise)).toBe(true);
    expect(s.savingsPaise).toBeGreaterThanOrEqual(0);
  }
  return r;
}

describe('computeSplit — equal mode', () => {
  it('1 person pays every shared fee and saves nothing', () => {
    const r = assertInvariants({ ...base, participants: people(1) });
    const s = r.shares[0]!;
    // 60 + 10 = 70; 18% GST = 12.60 => 82.60 shared
    expect(r.sharedFeesTotalPaise).toBe(8260);
    expect(s.sharedFeesTotalPaise).toBe(8260);
    expect(s.foodTaxPaise).toBe(1000); // 5% of ₹200
    expect(s.totalPaise).toBe(20000 + 1000 + 8260);
    expect(s.savingsPaise).toBe(0);
  });

  it('10 people: shares differ by at most 1 paise and sum exactly', () => {
    const r = assertInvariants({ ...base, participants: people(10) });
    const shares = r.shares.map((s) => s.sharedFeesTotalPaise);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(8260);
    expect(r.shares.every((s) => s.savingsPaise >= 8260 - 827)).toBe(true);
  });

  it('3 people: ₹82.60 of shared fees => 2754 / 2753 / 2753 paise', () => {
    const r = assertInvariants({ ...base, participants: people(3) });
    expect(r.shares.map((s) => s.sharedFeesTotalPaise).sort()).toEqual([2753, 2753, 2754]);
  });

  it('7 people: ₹70.80 of shared fees => three pay 1012 and four pay 1011 paise, nothing lost', () => {
    // ₹50 delivery + ₹10 platform + 18% GST (₹10.80) = 7080 paise; 7080 / 7 = 1011.43
    const r = assertInvariants({ ...base, deliveryFeePaise: 5000, platformFeePaise: 1000, participants: people(7) });
    const shares = r.shares.map((s) => s.sharedFeesTotalPaise);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(7080);
    expect(shares.filter((x) => x === 1012)).toHaveLength(3);
    expect(shares.filter((x) => x === 1011)).toHaveLength(4);
    expect(r.shares.every((s) => s.savingsPaise === 7080 - s.sharedFeesTotalPaise)).toBe(true);
  });

  it('₹1 split 3 ways => 34/33/33 paise, earliest joiner absorbs the extra paisa', () => {
    const r = assertInvariants({ ...base, deliveryFeePaise: 100, platformFeePaise: 0, sharedTaxBps: 0, participants: people(3) });
    expect(r.shares.map((s) => s.deliveryFeeSharePaise)).toEqual([34, 33, 33]);
  });

  it('spreads leftover paise across components so nobody pays 3 extra paise', () => {
    // 100, 100 and 13 paise components across 3 people each leave a 1-paise remainder
    const r = assertInvariants({ ...base, deliveryFeePaise: 100, platformFeePaise: 100, sharedTaxBps: 650, participants: people(3) });
    const shares = r.shares.map((s) => s.sharedFeesTotalPaise);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
  });

  it('includes individual tips and food tax only for the person who ordered', () => {
    const r = assertInvariants({
      ...base,
      participants: [
        { userId: 'a', itemsSubtotalPaise: 10000, tipPaise: 2000 },
        { userId: 'b', itemsSubtotalPaise: 30000 },
      ],
    });
    expect(r.shares[0]!.tipPaise).toBe(2000);
    expect(r.shares[1]!.tipPaise).toBe(0);
    expect(r.shares[0]!.foodTaxPaise).toBe(500);
    expect(r.shares[1]!.foodTaxPaise).toBe(1500);
    expect(r.shares[0]!.sharedFeesTotalPaise).toBe(4130);
  });

  it('rounds GST half-up on integer paise (no float drift)', () => {
    // 18% of 4999 = 899.82 -> 900
    const r = computeSplit({ ...base, deliveryFeePaise: 4999, platformFeePaise: 0, participants: people(1) });
    expect(r.sharedTaxPaise).toBe(900);
    // 5% of 2990 = 149.5 -> 150
    expect(computeSplit({ ...base, participants: people(1, 2990) }).shares[0]!.foodTaxPaise).toBe(150);
  });
});

describe('computeSplit — proportional mode', () => {
  it('weights shared fees by item subtotal', () => {
    const r = assertInvariants({
      ...base,
      mode: 'proportional',
      deliveryFeePaise: 6000,
      platformFeePaise: 0,
      sharedTaxBps: 0,
      participants: [
        { userId: 'big', itemsSubtotalPaise: 30000 },
        { userId: 'small', itemsSubtotalPaise: 10000 },
      ],
    });
    expect(r.shares.map((s) => s.deliveryFeeSharePaise)).toEqual([4500, 1500]);
  });

  it('largest remainder: 100 paise by weights 1:1:1 and 2:1', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(100, [2, 1])).toEqual([67, 33]);
    expect(allocate(7, [5, 3, 2])).toEqual([4, 2, 1]); // 3.5, 2.1, 1.4 -> remainder to the .5
  });

  it('falls back to equal when every subtotal is zero', () => {
    const r = assertInvariants({ ...base, mode: 'proportional', participants: people(4, 0) });
    const shares = r.shares.map((s) => s.sharedFeesTotalPaise);
    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
  });
});

describe('computeSplit — validation', () => {
  it.each([
    ['no participants', { participants: [] }],
    ['negative fee', { deliveryFeePaise: -1, participants: people(1) }],
    ['fractional paise', { platformFeePaise: 10.5, participants: people(1) }],
    ['duplicate user', { participants: [{ userId: 'x', itemsSubtotalPaise: 1 }, { userId: 'x', itemsSubtotalPaise: 1 }] }],
    ['bps out of range', { sharedTaxBps: 20000, participants: people(1) }],
  ])('rejects %s', (_name, patch) => {
    expect(() => computeSplit({ ...base, ...(patch as Partial<SplitInput>) } as SplitInput)).toThrow(RangeError);
  });
});

describe('computeSplit — property check', () => {
  it('holds every invariant for 2,000 random groups', () => {
    let seed = 42;
    const rand = (max: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % max;
    };
    for (let i = 0; i < 2000; i++) {
      const n = 1 + rand(10);
      assertInvariants({
        deliveryFeePaise: rand(20000),
        platformFeePaise: rand(3000),
        sharedTaxBps: rand(3000),
        foodTaxBps: rand(2000),
        mode: rand(2) ? 'equal' : 'proportional',
        participants: Array.from({ length: n }, (_, k) => ({ userId: `p${k}`, itemsSubtotalPaise: 1 + rand(100000), tipPaise: rand(3) ? 0 : rand(5000) })),
      });
    }
  });
});

describe('feePreview', () => {
  it('shows the popup numbers: per person now -> if you join', () => {
    const p = feePreview(base, 3); // 8260 shared
    expect(p.perPersonNowPaise).toBe(2754); // ceil(8260/3)
    expect(p.perPersonIfJoinPaise).toBe(2065); // 8260/4
    expect(p.joinerSavingsPaise).toBe(8260 - 2065);
  });
});
