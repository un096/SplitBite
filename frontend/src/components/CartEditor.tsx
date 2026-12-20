import { useEffect, useState, type ReactNode } from 'react';
import type { CartBody } from '../lib/api';
import { estimateTotal, sharedFeesTotal } from '../lib/estimate';
import { formatINR, rupeesToPaise } from '../lib/money';
import type { MenuItem, OrderParticipant, ParseOrderResult, Restaurant } from '../lib/types';
import { MenuPicker } from './MenuPicker';
import { SmartOrderInput } from './SmartOrderInput';
import { Button, Field, inputClass } from './ui';

interface Props {
  restaurant: Restaurant | null;
  menu: MenuItem[];
  /** where the AI order bar should look up the menu */
  aiTarget: { restaurantId?: string; orderId?: string };
  /** people who would share the fees after this submit (for the estimate line) */
  people: number;
  initial?: OrderParticipant | null;
  submitLabel: string;
  disabled?: boolean;
  onSubmit(cart: CartBody): Promise<void>;
  children?: ReactNode;
}

/** Your cart in a group order: AI order bar, manual menu browser, spending limit, tip and a live estimate. */
export function CartEditor({ restaurant, menu, aiTarget, people, initial, submitLabel, disabled, onSubmit, children }: Props) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [budget, setBudget] = useState('');
  const [tip, setTip] = useState('');
  const [source, setSource] = useState<'manual' | 'ai'>('manual');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the saved cart when it first arrives (or changes on the server) unless the user is mid-edit.
  const initialKey = initial ? JSON.stringify([initial.items, initial.maxBudgetPaise, initial.tipPaise]) : '';
  useEffect(() => {
    if (!initial) return;
    setQty(Object.fromEntries(initial.items.map((i) => [i.menuItemId, i.quantity])));
    setBudget(initial.maxBudgetPaise ? String(initial.maxBudgetPaise / 100) : '');
    setTip(initial.tipPaise ? String(initial.tipPaise / 100) : '');
    setSource(initial.source);
  }, [initialKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const lines = menu.filter((m) => (qty[m.id] ?? 0) > 0).map((m) => ({ item: m, q: qty[m.id]! }));
  const subtotal = lines.reduce((a, l) => a + l.item.pricePaise * l.q, 0);
  const tipPaise = tip ? rupeesToPaise(Number(tip) || 0) : 0;
  const budgetPaise = budget ? rupeesToPaise(Number(budget) || 0) : null;
  const est = restaurant
    ? estimateTotal({ subtotalPaise: subtotal, tipPaise, foodTaxBps: restaurant.fees.foodTaxBps, sharedTotalPaise: sharedFeesTotal(restaurant.fees), people })
    : null;
  const overBudget = budgetPaise != null && est != null && est.total > budgetPaise;
  const prepMax = lines.reduce((a, l) => Math.max(a, l.item.prepTimeMin), 0);

  function applyParse(r: ParseOrderResult) {
    if (r.items.length > 0) {
      setQty(Object.fromEntries(r.items.map((i) => [i.menu_item_id, i.qty])));
      setSource('ai');
    }
    if (r.max_budget) setBudget(String(r.max_budget / 100));
  }

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onSubmit({ items: lines.map((l) => ({ menuItemId: l.item.id, quantity: l.q })), tipPaise, maxBudgetPaise: budgetPaise, source });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <SmartOrderInput target={aiTarget} onApply={applyParse} disabled={disabled} />
      <div>
        <h3 className="mb-2 text-sm font-medium">Menu</h3>
        {menu.length === 0 ? (
          <p className="text-sm text-muted">Loading menu…</p>
        ) : (
          <MenuPicker
            menu={menu}
            qty={qty}
            disabled={disabled}
            onChange={(id, q) => {
              setQty((cur) => ({ ...cur, [id]: q }));
              setSource('manual');
            }}
          />
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Spending limit (optional)" hint="If your final share goes over this, you're dropped instead of charged.">
          <input className={`${inputClass} num`} inputMode="decimal" placeholder="₹" value={budget} disabled={disabled}
            onChange={(e) => setBudget(e.target.value.replace(/[^\d.]/g, ''))} />
        </Field>
        <Field label="Tip for the rider (optional)">
          <input className={`${inputClass} num`} inputMode="decimal" placeholder="₹" value={tip} disabled={disabled}
            onChange={(e) => setTip(e.target.value.replace(/[^\d.]/g, ''))} />
        </Field>
      </div>
      {est && subtotal > 0 && (
        <p className="num text-sm text-muted">
          About <span className="font-display text-lg font-bold text-text">{formatINR(est.total)}</span> with {people} {people === 1 ? 'person' : 'people'}:
          items {formatINR(subtotal)}, GST {formatINR(est.foodTax)}, fee share {formatINR(est.feeShare)}
          {tipPaise > 0 && `, tip ${formatINR(tipPaise)}`}. Kitchen time about {prepMax} min.
          {overBudget && <span className="block text-chili">That's above your {formatINR(budgetPaise!)} limit.</span>}
        </p>
      )}
      {error && <p className="text-sm text-chili" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        {children}
        <Button variant="primary" onClick={submit} disabled={disabled || busy || lines.length === 0} className="px-5">
          {busy ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </div>
  );
}
