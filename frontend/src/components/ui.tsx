import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const styles: Record<Variant, string> = {
  primary: 'bg-turmeric text-ink hover:brightness-95 font-semibold',
  secondary: 'border border-rule text-text hover:bg-surface-2',
  ghost: 'text-muted hover:text-text hover:bg-surface-2',
  danger: 'border border-chili/40 text-chili hover:bg-chili/10',
};

export function Button({ variant = 'secondary', className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-2 rounded-md px-3.5 py-2 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${styles[variant]} ${className}`}
    />
  );
}

/** Indian food-label mark: green square + dot for veg, brown square + triangle for non-veg. */
export function VegMark({ veg }: { veg: boolean }) {
  return (
    <span
      role="img"
      aria-label={veg ? 'Vegetarian' : 'Non-vegetarian'}
      className={`inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center border-[1.5px] ${veg ? 'border-leaf' : 'border-[#8a3b12]'}`}
    >
      {veg ? (
        <span className="h-1.5 w-1.5 rounded-full bg-leaf" />
      ) : (
        <span className="h-0 w-0 border-x-[3.5px] border-b-[6px] border-x-transparent border-b-[#8a3b12]" />
      )}
    </span>
  );
}

export function Avatars({ names, max = 4 }: { names: string[]; max?: number }) {
  const shown = names.slice(0, max);
  return (
    <span className="flex -space-x-1.5" aria-label={names.join(', ')}>
      {shown.map((n, i) => (
        <span
          key={`${n}-${i}`}
          className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface bg-surface-2 text-xs font-semibold text-text"
          title={n}
        >
          {n.slice(0, 1).toUpperCase()}
        </span>
      ))}
      {names.length > max && (
        <span className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-surface bg-ink text-[11px] text-white">
          +{names.length - max}
        </span>
      )}
    </span>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="text-sm font-medium text-text">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export const inputClass =
  'mt-1 w-full rounded-md border border-rule bg-surface px-3 py-2 text-sm text-text placeholder:text-muted/70 focus:border-turmeric focus:outline-none';
