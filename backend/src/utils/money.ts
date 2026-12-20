/** All money is stored and computed as integer paise. Rupees only appear at the edges (UI, LLM text). */

export function rupeesToPaise(rupees: number): number {
  if (!Number.isFinite(rupees)) throw new RangeError('rupees must be finite');
  return Math.round(rupees * 100);
}

export function formatINR(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = rupees.toLocaleString('en-IN');
  return rem === 0 ? `${sign}₹${grouped}` : `${sign}₹${grouped}.${String(rem).padStart(2, '0')}`;
}

export function assertPaise(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${field} must be a non-negative integer number of paise (got ${value})`);
  }
}

/** Basis points: 10000 bps = 100%. Uses round-half-up on integer math. */
export function applyBps(amountPaise: number, bps: number): number {
  return Math.floor((amountPaise * bps + 5000) / 10000);
}
