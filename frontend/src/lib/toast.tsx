import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

export interface Toast { id: number; tone: 'info' | 'success' | 'error'; text: string }
interface ToastState { toasts: Toast[]; push(tone: Toast['tone'], text: string): void; dismiss(id: number): void }

const Ctx = createContext<ToastState | null>(null);
let seq = 0;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (tone: Toast['tone'], text: string) => {
      const id = ++seq;
      setToasts((t) => [...t.slice(-3), { id, tone, text }]);
      setTimeout(() => dismiss(id), tone === 'error' ? 7000 : 4500);
    },
    [dismiss],
  );
  const value = useMemo(() => ({ toasts, push, dismiss }), [toasts, push, dismiss]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useToasts() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useToasts outside ToastProvider');
  return v;
}
