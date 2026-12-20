import { X } from 'lucide-react';
import { useToasts } from '../lib/toast';

const tone = { info: 'border-rule', success: 'border-leaf', error: 'border-chili' } as const;

export function Toasts() {
  const { toasts, dismiss } = useToasts();
  return (
    <div className="pointer-events-none fixed left-1/2 top-3 z-[60] flex w-[min(420px,calc(100vw-2rem))] -translate-x-1/2 flex-col gap-2" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`anim-popup pointer-events-auto flex items-start gap-3 rounded-md border-l-4 bg-surface px-4 py-3 text-sm shadow-lg ${tone[t.tone]}`}>
          <p className="flex-1">{t.text}</p>
          <button onClick={() => dismiss(t.id)} className="text-muted hover:text-text" aria-label="Dismiss">
            <X size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
