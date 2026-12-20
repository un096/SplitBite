// Display-only estimates. The server's split (integer paise, largest remainder) is always the source of truth.
export const applyBps = (paise: number, bps: number) => Math.floor((paise * bps + 5000) / 10000);

export function sharedFeesTotal(fees: { deliveryFeePaise: number; platformFeePaise: number; sharedTaxBps: number }) {
  const base = fees.deliveryFeePaise + fees.platformFeePaise;
  return base + applyBps(base, fees.sharedTaxBps);
}

export function estimateTotal(p: { subtotalPaise: number; tipPaise: number; foodTaxBps: number; sharedTotalPaise: number; people: number }) {
  const foodTax = applyBps(p.subtotalPaise, p.foodTaxBps);
  const feeShare = Math.ceil(p.sharedTotalPaise / Math.max(1, p.people));
  return { foodTax, feeShare, total: p.subtotalPaise + foodTax + feeShare + p.tipPaise };
}
