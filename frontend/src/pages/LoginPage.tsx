import { LocateFixed } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Button, Field, inputClass } from '../components/ui';
import { useAuth } from '../lib/auth';
import { currentPosition } from '../lib/geo';

export function LoginPage() {
  const { login, register, config } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [blockId, setBlockId] = useState(config?.blocks.find((b) => b.id === 'block-b')?.id ?? config?.blocks[0]?.id ?? '');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === 'login') await login(email, password);
      else await register({ name, email, password, hostelBlockId: blockId || null, homeLat: coords?.lat ?? null, homeLng: coords?.lng ?? null });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function demo(demoEmail: string) {
    if (!config?.demo) return;
    setBusy(true);
    setError(null);
    try {
      await login(demoEmail, config.demo.password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function locate() {
    setError(null);
    try {
      setCoords(await currentPosition());
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const byBlock = new Map<string, { name: string; email: string }[]>();
  for (const u of config?.demo?.users ?? []) byBlock.set(u.hostelBlockId, [...(byBlock.get(u.hostelBlockId) ?? []), u]);

  return (
    <main className="mx-auto grid min-h-screen max-w-5xl items-center gap-12 px-6 py-12 md:grid-cols-[1.1fr_1fr]">
      <section>
        <p className="font-display text-xl font-extrabold tracking-tight">SplitBite</p>
        <h1 className="mt-8 max-w-md font-display text-5xl font-extrabold leading-[1.02] tracking-tight md:text-6xl">
          One delivery fee. Your whole corridor.
        </h1>
        <p className="mt-5 max-w-md text-lg text-muted">
          When someone in your hostel block starts an order, you get a popup with a countdown. Add your items, and the delivery fee is split to the paisa.
        </p>
        <dl className="mt-10 grid max-w-md grid-cols-3 gap-4 border-t border-rule pt-5 text-sm">
          <div>
            <dt className="text-muted">Alone</dt>
            <dd className="num font-display text-2xl font-bold">₹82.60</dd>
          </div>
          <div>
            <dt className="text-muted">With 3 others</dt>
            <dd className="num font-display text-2xl font-bold">₹20.65</dd>
          </div>
          <div>
            <dt className="text-muted">You keep</dt>
            <dd className="num font-display text-2xl font-bold text-leaf">₹61.95</dd>
          </div>
        </dl>
      </section>

      <section className="rounded-xl border border-rule bg-surface p-6 shadow-sm">
        <div className="mb-6 flex gap-1 rounded-md bg-surface-2 p-1 text-sm" role="tablist">
          {(['login', 'register'] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
              className={`flex-1 rounded px-3 py-1.5 ${mode === m ? 'bg-surface font-semibold shadow-sm' : 'text-muted'}`}>
              {m === 'login' ? 'Sign in' : 'Create account'}
            </button>
          ))}
        </div>
        <form onSubmit={submit} className="space-y-4">
          {mode === 'register' && (
            <>
              <Field label="Name">
                <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={40} autoComplete="name" />
              </Field>
              <Field label="Hostel block" hint="People in the same block, or within 300 m of you, see each other's orders.">
                <select className={inputClass} value={blockId} onChange={(e) => setBlockId(e.target.value)}>
                  {config?.blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </Field>
              <div className="flex items-center justify-between gap-3 text-sm">
                <span className="text-muted">
                  {coords ? `Location saved: ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)}` : 'Optional: share your room location for radius matching.'}
                </span>
                <Button type="button" onClick={locate}>
                  <LocateFixed size={16} /> {coords ? 'Update' : 'Use my location'}
                </Button>
              </div>
            </>
          )}
          <Field label="Email">
            <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
          </Field>
          <Field label="Password" hint={mode === 'register' ? 'At least 8 characters.' : undefined}>
            <input className={inputClass} type="password" value={password} onChange={(e) => setPassword(e.target.value)} required
              minLength={mode === 'register' ? 8 : 1} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
          </Field>
          {error && <p className="text-sm text-chili" role="alert">{error}</p>}
          <Button variant="primary" type="submit" disabled={busy} className="w-full py-2.5">
            {mode === 'login' ? 'Sign in' : 'Create account'}
          </Button>
        </form>

        {config?.demo && (
          <div className="mt-6 border-t border-rule pt-5">
            <p className="text-sm text-muted">
              Demo students (password <span className="font-medium text-text">{config.demo.password}</span>). Sign in as two people from the same block in two browser windows to see the popup.
            </p>
            {[...byBlock.entries()].map(([block, users]) => (
              <div key={block} className="mt-3">
                <p className="text-xs text-muted">{config.blocks.find((b) => b.id === block)?.name ?? block}</p>
                <div className="mt-1 flex flex-wrap gap-2">
                  {users.map((u) => (
                    <Button key={u.email} onClick={() => demo(u.email)} disabled={busy}>{u.name}</Button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
