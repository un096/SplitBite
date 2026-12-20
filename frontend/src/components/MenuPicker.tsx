import { Minus, Plus } from 'lucide-react';
import type { MenuItem } from '../lib/types';
import { formatINR } from '../lib/money';
import { VegMark } from './ui';

export function MenuPicker({ menu, qty, onChange, disabled }: { menu: MenuItem[]; qty: Record<string, number>; onChange(id: string, q: number): void; disabled?: boolean }) {
  return (
    <ul className={`divide-y divide-rule rounded-md border border-rule ${disabled ? 'pointer-events-none opacity-60' : ''}`}>
      {menu.map((m) => {
        const q = qty[m.id] ?? 0;
        return (
          <li key={m.id} className={`flex items-center gap-3 px-3 py-2.5 ${q > 0 ? 'bg-turmeric/10' : ''}`}>
            <VegMark veg={m.isVeg} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{m.name}</span>
              <span className="num text-xs text-muted">
                {formatINR(m.pricePaise)}, about {m.prepTimeMin} min to prepare
              </span>
            </span>
            {q === 0 ? (
              <button onClick={() => onChange(m.id, 1)} className="rounded-md border border-rule px-3 py-1 text-sm font-medium hover:bg-surface-2" aria-label={`Add ${m.name}`}>
                Add
              </button>
            ) : (
              <span className="flex items-center rounded-md border border-rule">
                <button onClick={() => onChange(m.id, q - 1)} className="px-2 py-1 text-muted hover:text-text" aria-label={`Remove one ${m.name}`}>
                  <Minus size={14} />
                </button>
                <span className="num w-6 text-center text-sm font-semibold" aria-live="polite">{q}</span>
                <button onClick={() => onChange(m.id, Math.min(20, q + 1))} className="px-2 py-1 text-muted hover:text-text" aria-label={`Add one more ${m.name}`}>
                  <Plus size={14} />
                </button>
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
