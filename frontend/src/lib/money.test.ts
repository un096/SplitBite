import { describe, expect, it } from 'vitest';
import { formatINR } from './money';

describe('formatINR', () => {
  it('formats whole rupees, paise and Indian digit grouping', () => {
    expect(formatINR(6000)).toBe('₹60');
    expect(formatINR(8260)).toBe('₹82.60');
    expect(formatINR(12345678)).toBe('₹1,23,456.78');
    expect(formatINR(5)).toBe('₹0.05');
  });
});
