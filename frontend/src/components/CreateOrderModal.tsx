import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLive } from '../lib/live';
import { useToasts } from '../lib/toast';
import type { MenuItem, OrderView, Prediction, Restaurant, SplitMode } from '../lib/types';
import { CartEditor } from './CartEditor';
import { Field, inputClass } from './ui';

/** Start a group order: restaurant, delivery zone, join window (with the AI forecast) and your own cart. */
export function CreateOrderModal({ onClose, onCreated }: { onClose(): void; onCreated(order: OrderView): void }) {
  const { user, config } = useAuth();
  const { upsert, bumpAi } = useLive();
  const { push } = useToasts();
  const panelRef = useRef<HTMLDivElement>(null);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [restaurantId, setRestaurantId] = useState('');
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [blockId, setBlockId] = useState(user?.hostelBlockId ?? config?.blocks[0]?.id ?? '');
  const [windowMin, setWindowMin] = useState(5);
  const [windowTouched, setWindowTouched] = useState(false);
  const [splitMode, setSplitMode] = useState<SplitMode>('equal');
  const [prediction, setPrediction] = useState<Prediction | null>(null);

  const minW = Math.ceil((config?.minJoinWindowSec ?? 180) / 60);
  const maxW = Math.floor((config?.maxJoinWindowSec ?? 600) / 60);

  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  useEffect(() => {
    api.restaurants().then(({ restaurants }) => {
      setRestaurants(restaurants);
      setRestaurantId((id) => id || restaurants[0]?.id || '');
    }).catch((e: Error) => push('error', e.message));
  }, [push]);

  useEffect(() => {
    if (!restaurantId) return;
    setMenu([]);
    api.restaurant(restaurantId).then(({ restaurant, menu }) => {
      setRestaurant(restaurant);
      setMenu(menu);
    }).catch((e: Error) => push('error', e.message));
  }, [restaurantId, push]);

  // AI join forecast for this restaurant, zone and window (debounced; recommends a window until the user picks one).
  useEffect(() => {
    if (!restaurantId) return;
    const t = setTimeout(() => {
      api.predictWindow(restaurantId, blockId || null, windowTouched ? windowMin : undefined)
        .then(({ prediction }) => {
          setPrediction(prediction);
          if (!windowTouched) setWindowMin(prediction.recommendedWindowMin);
          bumpAi();
        })
        .catch(() => setPrediction(null));
    }, 300);
    return () => clearTimeout(t);
  }, [restaurantId, blockId, windowMin, windowTouched]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-ink/50 sm:items-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="create-title"
        className="anim-popup flex max-h-[94vh] w-full max-w-2xl flex-col rounded-t-xl bg-bg shadow-2xl outline-none sm:rounded-xl">
        <header className="flex items-start gap-4 border-b border-rule px-5 py-4">
          <h2 id="create-title" className="flex-1 font-display text-2xl font-bold">Start a group order</h2>
          <button onClick={onClose} className="rounded p-1 text-muted hover:text-text" aria-label="Close">
            <X size={20} />
          </button>
        </header>
        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Restaurant">
              <select className={inputClass} value={restaurantId}
                onChange={(e) => { setRestaurantId(e.target.value); setWindowTouched(false); }}>
                {restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}, {r.cuisine}</option>)}
              </select>
            </Field>
            <Field label="Deliver to">
              <select className={inputClass} value={blockId} onChange={(e) => { setBlockId(e.target.value); setWindowTouched(false); }}>
                {config?.blocks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
            <div className="sm:col-span-2">
              <div className="flex items-baseline justify-between">
                <label htmlFor="window" className="text-sm font-medium">Time for others to join</label>
                <span className="num font-display text-xl font-bold">{windowMin} min</span>
              </div>
              <input id="window" type="range" min={minW} max={maxW} value={windowMin} className="mt-2 w-full accent-[#b8860b]"
                onChange={(e) => { setWindowTouched(true); setWindowMin(Number(e.target.value)); }} />
              {prediction && (
                <div className="mt-3 flex items-start gap-4 rounded-md bg-surface px-4 py-3">
                  <p className="num font-display text-4xl font-extrabold leading-none">{prediction.joinProbabilityPct}%</p>
                  <p className="text-sm">
                    <span className="text-muted">chance someone joins; {prediction.groupOf3ProbabilityPct}% for a group of 3+. {prediction.onlineNeighbours} online nearby.</span>
                    <br />
                    {prediction.rationale}
                    {windowTouched && windowMin !== prediction.recommendedWindowMin && (
                      <button className="ml-1 underline underline-offset-2" onClick={() => setWindowMin(prediction.recommendedWindowMin)}>
                        Use {prediction.recommendedWindowMin} min
                      </button>
                    )}
                  </p>
                </div>
              )}
            </div>
            <Field label="Split the fees">
              <div className="mt-1 flex rounded-md border border-rule p-0.5 text-sm" role="radiogroup">
                {(['equal', 'proportional'] as const).map((m) => (
                  <button key={m} role="radio" aria-checked={splitMode === m} onClick={() => setSplitMode(m)}
                    className={`flex-1 rounded px-2 py-1.5 ${splitMode === m ? 'bg-ink text-white dark:bg-[#e9ede5] dark:text-ink' : 'text-muted'}`}>
                    {m === 'equal' ? 'Equally' : 'By order size'}
                  </button>
                ))}
              </div>
            </Field>
            {restaurant && (
              <p className="self-end text-sm text-muted">
                Minimum food order for the group: <span className="num font-semibold text-text">₹{restaurant.minOrderPaise / 100}</span>
              </p>
            )}
          </div>
          <CartEditor
            restaurant={restaurant}
            menu={menu}
            aiTarget={{ restaurantId }}
            people={1}
            submitLabel="Start order"
            onSubmit={async (cart) => {
              const { order } = await api.createOrder({ ...cart, restaurantId, blockId: blockId || null, joinWindowSec: windowMin * 60, splitMode });
              upsert(order);
              push('success', order.notifiedCount > 0
                ? `Order started. ${order.notifiedCount} ${order.notifiedCount === 1 ? 'person' : 'people'} nearby got a popup.`
                : 'Order started. Nobody nearby is online yet; anyone who opens SplitBite will see it.');
              onCreated(order);
            }}
          />
        </div>
      </div>
    </div>
  );
}
