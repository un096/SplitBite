import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Countdown } from '../components/Countdown';
import { CreateOrderModal } from '../components/CreateOrderModal';
import { ForecastChart } from '../components/ForecastChart';
import { Avatars, Button } from '../components/ui';
import { useNow } from '../hooks/useNow';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLive } from '../lib/live';
import { formatINR } from '../lib/money';
import { timeAgo } from '../lib/time';
import type { Prediction, Restaurant } from '../lib/types';

const statusText: Record<string, string> = { locked: 'Locked', failed: 'Not placed', cancelled: 'Cancelled' };

/** Active nearby orders with live countdowns, plus the join forecast. */
export function FeedPage() {
  const { user, config } = useAuth();
  const { orders, serverOffset, status } = useLive();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const now = useNow(1000) + serverOffset;
  const block = config?.blocks.find((b) => b.id === user?.hostelBlockId);

  const open = orders
    .filter((o) => o.status === 'open' && new Date(o.expiresAt).getTime() > now - 5000)
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
  const recent = orders
    .filter((o) => o.status !== 'open' && o.participants.some((p) => p.userId === user?.id))
    .sort((a, b) => (b.lockedAt ?? b.createdAt).localeCompare(a.lockedAt ?? a.createdAt))
    .slice(0, 6);
  const hosting = open.some((o) => o.creatorId === user?.id);

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-14">
      <section aria-labelledby="feed-title">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 id="feed-title" className="font-display text-4xl font-extrabold tracking-tight md:text-5xl">{block?.name ?? 'Nearby orders'}</h1>
            <p className="mt-1 text-muted">
              {open.length === 0 ? 'No open orders nearby' : `${open.length} open ${open.length === 1 ? 'order' : 'orders'} within ${config?.defaultRadiusM ?? 300} m`}
              {status !== 'live' && ', reconnecting for live updates'}
            </p>
          </div>
          <Button variant="primary" onClick={() => setCreating(true)} disabled={hosting} title={hosting ? 'You already have an open order' : undefined} className="px-4 py-2.5">
            <Plus size={18} /> Start a group order
          </Button>
        </div>

        <ul className="mt-6 divide-y divide-rule border-y border-rule">
          {open.length === 0 && (
            <li className="py-10 text-center">
              <p className="font-display text-xl font-bold">Hungry? Be the one who starts it.</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-muted">
                Everyone online in {block?.name ?? 'your block'} gets a popup and can add their items before the timer runs out.
              </p>
            </li>
          )}
          {open.map((o) => {
            const joined = o.participants.some((p) => p.userId === user?.id);
            return (
              <li key={o.id} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-3 py-4 md:grid-cols-[minmax(0,1.6fr)_auto_auto_auto_auto]">
                <Link to={`/orders/${o.id}`} className="min-w-0">
                  <span className="block truncate font-display text-lg font-bold">{o.restaurant.name}</span>
                  <span className="block truncate text-sm text-muted">
                    {o.creatorId === user?.id ? 'Your order' : `Started by ${o.creatorName}`}, to {o.block?.name ?? 'pickup point'}
                  </span>
                </Link>
                <div className="col-start-2 row-start-1 md:col-start-auto md:row-start-auto">
                  <Countdown expiresAt={o.expiresAt} totalSec={o.joinWindowSec} offset={serverOffset} />
                </div>
                <div className="flex items-center gap-2">
                  <Avatars names={o.participants.map((p) => p.userName)} />
                  <span className="text-sm text-muted">{o.participantCount} in</span>
                </div>
                <div className="num text-sm">
                  {joined ? (
                    <>
                      <span className="text-muted">Fee each </span>
                      <span className="font-semibold">{formatINR(o.preview.perPersonNowPaise)}</span>
                    </>
                  ) : (
                    <>
                      <span className="text-muted line-through">{formatINR(o.preview.perPersonNowPaise)}</span>{' '}
                      <span className="font-semibold text-leaf">{formatINR(o.preview.perPersonIfJoinPaise)}</span>
                      <span className="text-muted"> fee if you join</span>
                    </>
                  )}
                </div>
                <div className="justify-self-end">
                  <Button variant={joined ? 'secondary' : 'primary'} onClick={() => navigate(`/orders/${o.id}`)}>
                    {joined ? 'Open room' : 'Join & split fee'}
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>

        {recent.length > 0 && (
          <div className="mt-10">
            <h2 className="font-display text-lg font-bold">Your recent orders</h2>
            <ul className="mt-2 divide-y divide-rule">
              {recent.map((o) => {
                const mine = o.settlement?.rows.find((r) => r.userId === user?.id);
                return (
                  <li key={o.id}>
                    <Link to={`/orders/${o.id}`} className="flex w-full items-center gap-4 py-3 hover:bg-surface-2/60">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{o.restaurant.name}</span>
                        <span className="block truncate text-sm text-muted">
                          {mine && !mine.isPayee
                            ? `${mine.status === 'PAID' ? 'You paid' : 'You owe'} ${o.settlement!.payeeName} ${formatINR(mine.amountPaise)}`
                            : o.summary}
                        </span>
                      </span>
                      {mine && !mine.isPayee && (
                        <span className={`text-sm ${mine.status === 'PAID' ? 'text-leaf' : 'text-turmeric-deep dark:text-turmeric'}`}>
                          {mine.status === 'PAID' ? 'Paid' : 'Payment pending'}
                        </span>
                      )}
                      {!mine && <span className={`text-sm ${o.status === 'locked' ? 'text-leaf' : 'text-chili'}`}>{statusText[o.status]}</span>}
                      <span className="hidden text-sm text-muted sm:inline">{timeAgo(o.lockedAt ?? o.createdAt, now)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </section>

      <div className="lg:border-l lg:border-rule lg:pl-10">
        <ForecastCard />
      </div>

      {creating && (
        <CreateOrderModal
          onClose={() => setCreating(false)}
          onCreated={(o) => {
            setCreating(false);
            navigate(`/orders/${o.id}`);
          }}
        />
      )}
    </div>
  );
}

function ForecastCard() {
  const { user } = useAuth();
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [rid, setRid] = useState('');
  const [prediction, setPrediction] = useState<Prediction | null>(null);

  useEffect(() => {
    api.restaurants().then(({ restaurants }) => {
      setRestaurants(restaurants);
      setRid((r) => r || restaurants[0]?.id || '');
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!rid) return;
    const load = () => api.predictWindow(rid, user?.hostelBlockId ?? null, 5).then((r) => setPrediction(r.prediction)).catch(() => undefined);
    void load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [rid, user?.hostelBlockId]);

  return (
    <section aria-labelledby="forecast-title">
      <div className="flex items-center justify-between gap-2">
        <h2 id="forecast-title" className="font-display text-lg font-bold">Join forecast</h2>
        <select aria-label="Restaurant for the forecast" className="max-w-[55%] rounded-md border border-rule bg-surface px-2 py-1 text-sm" value={rid} onChange={(e) => setRid(e.target.value)}>
          {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </div>
      {prediction ? (
        <>
          <p className="mt-3 flex items-baseline gap-2">
            <span className="num font-display text-5xl font-extrabold leading-none">{prediction.joinProbabilityPct}%</span>
            <span className="text-sm text-muted">chance at least one neighbour joins a 5-minute order</span>
          </p>
          <p className="mt-2 text-sm">{prediction.rationale}</p>
          <p className="mt-1 text-xs text-muted">
            {prediction.onlineNeighbours} online nearby, about {prediction.expectedJoiners} expected to join. Model {prediction.model}.
          </p>
          <ForecastChart p={prediction} />
        </>
      ) : (
        <p className="mt-3 text-sm text-muted">Loading forecast…</p>
      )}
    </section>
  );
}
