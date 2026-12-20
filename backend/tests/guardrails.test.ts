import { detectItemAnomalies, evaluateLock } from '../src/services/guardrails/orderGuardrails';
import { extractNumbers, sanitizeUserText, verifyNumbersGrounded } from '../src/services/guardrails/textGuardrails';
import type { Participant } from '../src/types';

const p = (userId: string, subtotal: number, extra: Partial<Participant> = {}): Participant => ({
  id: `p-${userId}`,
  orderId: 'o',
  userId,
  userName: userId.toUpperCase(),
  items: [{ menuItemId: 'm1', name: 'Thali', unitPricePaise: subtotal, quantity: 1, lineTotalPaise: subtotal }],
  itemsSubtotalPaise: subtotal,
  tipPaise: 0,
  maxBudgetPaise: null,
  source: 'manual',
  joinedAt: new Date(),
  ...extra,
});

const fees = { deliveryFeePaise: 6000, platformFeePaise: 1000, sharedTaxBps: 1800, foodTaxBps: 500 };
const restaurant = { name: 'Dhaba', minOrderPaise: 25000 };

describe('evaluateLock', () => {
  it('locks a healthy group and returns an exact split', () => {
    const r = evaluateLock({ restaurant, fees, mode: 'equal', creatorId: 'a', participants: [p('a', 20000), p('b', 15000), p('c', 12000)] });
    expect(r.ok).toBe(true);
    expect(r.split!.participantCount).toBe(3);
    expect(r.flags).toEqual([]);
  });

  it('cascading budget drops reach a fixed point', () => {
    // When d is dropped, c's share rises above c's budget too; both must go.
    const r = evaluateLock({
      restaurant: { ...restaurant, minOrderPaise: 0 },
      fees,
      mode: 'equal',
      creatorId: 'a',
      participants: [p('a', 30000), p('b', 5000), p('c', 5000, { maxBudgetPaise: 7500 }), p('d', 5000, { maxBudgetPaise: 5100 })],
    });
    expect(r.ok).toBe(true);
    expect(r.dropped.map((d) => d.userId)).toEqual(['d', 'c']);
    expect(r.kept.map((k) => k.userId)).toEqual(['a', 'b']);
    for (const s of r.split!.shares) {
      const budget = r.kept.find((k) => k.userId === s.userId)!.maxBudgetPaise;
      if (budget != null) expect(s.totalPaise).toBeLessThanOrEqual(budget);
    }
  });

  it('fails when the creator cannot afford the order', () => {
    const r = evaluateLock({ restaurant, fees, mode: 'equal', creatorId: 'a', participants: [p('a', 30000, { maxBudgetPaise: 30000 })] });
    expect(r.ok).toBe(false);
  });

  it('fails when dropping people pushes the order below the restaurant minimum', () => {
    const r = evaluateLock({
      restaurant,
      fees,
      mode: 'equal',
      creatorId: 'a',
      participants: [p('a', 15000), p('b', 15000, { maxBudgetPaise: 15100 })],
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('Minimum order value not met');
    expect(r.flags.map((f) => f.code)).toContain('MIN_ORDER_NOT_MET');
  });
});

describe('detectItemAnomalies', () => {
  it('flags quantity outliers and duplicate lines', () => {
    const odd = p('a', 50000, {
      items: [
        { menuItemId: 'm1', name: 'Naan', unitPricePaise: 4500, quantity: 12, lineTotalPaise: 54000 },
        { menuItemId: 'm1', name: 'Naan', unitPricePaise: 4500, quantity: 1, lineTotalPaise: 4500 },
      ],
    });
    expect(detectItemAnomalies([odd]).map((f) => f.code).sort()).toEqual(['DUPLICATE_LINE', 'QUANTITY_OUTLIER']);
  });

  it('flags a subtotal far above the group median (but not small orders)', () => {
    const flags = detectItemAnomalies([p('a', 20000), p('b', 18000), p('c', 250000)]);
    expect(flags).toEqual([expect.objectContaining({ code: 'SUBTOTAL_OUTLIER', userId: 'c' })]);
    expect(detectItemAnomalies([p('a', 2000), p('b', 2000), p('c', 9000)])).toEqual([]);
  });
});

describe('text guardrails', () => {
  it('sanitizes control characters and caps length', () => {
    expect(sanitizeUserText('2 naan\u0000\u0007 please\n\n  now')).toBe('2 naan please now');
    expect(sanitizeUserText('x'.repeat(900))).toHaveLength(500);
  });

  it('extracts rupee amounts with commas and decimals', () => {
    expect(extractNumbers('₹1,200.50 split 4 ways (₹15 each)')).toEqual([1200.5, 4, 15]);
  });

  it('rejects LLM text that invents a number', () => {
    expect(verifyNumbersGrounded('4 students saved ₹45 each', [4, 45, 60]).ok).toBe(true);
    const bad = verifyNumbersGrounded('4 students saved ₹50 each', [4, 45, 60]);
    expect(bad).toEqual({ ok: false, ungrounded: [50] });
  });
});
