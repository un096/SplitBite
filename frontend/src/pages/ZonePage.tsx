import { LocateFixed } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { currentPosition } from '../lib/geo';
import { useToasts } from '../lib/toast';
import type { Zone } from '../lib/types';

/** Pick your hostel zone and (optionally) share coordinates for 300 m radius matching. */
export function ZonePage() {
  const { user, updateMe } = useAuth();
  const { push } = useToasts();
  const [zones, setZones] = useState<Zone[]>([]);
  const [radius, setRadius] = useState(300);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.zones().then((r) => {
      setZones(r.zones);
      setRadius(r.defaultRadiusM);
    }).catch((e: Error) => push('error', e.message));
  }, [push]);

  async function save(b: Parameters<typeof updateMe>[0], done: string) {
    setBusy(true);
    try {
      await updateMe(b);
      push('success', done);
      setZones((await api.zones()).zones);
    } catch (e) {
      push('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="max-w-2xl">
      <h1 className="font-display text-4xl font-extrabold tracking-tight">Your zone</h1>
      <p className="mt-2 text-muted">
        You get a popup when someone in your hostel block starts an order, or when they are within {radius} m of your saved location.
      </p>

      <ul className="mt-6 divide-y divide-rule border-y border-rule" aria-label="Hostel zones">
        {zones.map((z) => {
          const mine = z.id === user?.hostelBlockId;
          return (
            <li key={z.id} className="flex items-center gap-4 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{z.name}</span>
                <span className="num block text-sm text-muted">
                  {z.onlineCount} online now, {z.openOrders} open {z.openOrders === 1 ? 'order' : 'orders'}
                </span>
              </span>
              {mine ? (
                <span className="text-sm font-semibold text-leaf">Your zone</span>
              ) : (
                <Button disabled={busy} onClick={() => save({ hostelBlockId: z.id }, `You're now in ${z.name}.`)}>Move here</Button>
              )}
            </li>
          );
        })}
      </ul>

      <section className="mt-10" aria-labelledby="loc-title">
        <h2 id="loc-title" className="font-display text-xl font-bold">Exact location (optional)</h2>
        <p className="num mt-1 text-sm text-muted">
          {user?.homeLat != null && user.homeLng != null
            ? `Saved: ${user.homeLat.toFixed(5)}, ${user.homeLng.toFixed(5)}.`
            : 'Not shared. Matching uses your hostel block only.'}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            disabled={busy}
            onClick={async () => {
              try {
                const c = await currentPosition();
                await save({ homeLat: c.lat, homeLng: c.lng }, 'Location saved.');
              } catch (e) {
                push('error', (e as Error).message);
              }
            }}
          >
            <LocateFixed size={16} /> Use my current location
          </Button>
          {user?.homeLat != null && (
            <Button variant="ghost" disabled={busy} onClick={() => save({ homeLat: null, homeLng: null }, 'Location removed.')}>
              Remove location
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
