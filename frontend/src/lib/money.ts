/** Paise -> "₹1,234" or "₹82.60". All money from the API is integer paise. */
export function formatINR(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const rem = abs % 100;
  const grouped = rupees.toLocaleString('en-IN');
  return rem === 0 ? `${sign}₹${grouped}` : `${sign}₹${grouped}.${String(rem).padStart(2, '0')}`;
}

export const rupeesToPaise = (r: number) => Math.round(r * 100);
