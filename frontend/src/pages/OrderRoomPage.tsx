import { ArrowLeft, CheckCircle2, CircleAlert, Receipt, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { CartEditor } from '../components/CartEditor';
import { Countdown } from '../components/Countdown';
import { SplitDrawer } from '../components/SplitDrawer';
import { Button, VegMark } from '../components/ui';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useLive } from '../lib/live';
import { formatINR } from '../lib/money';
import { useToasts } from '../lib/toast';
import type { MenuItem, OrderSummary, OrderView, Restaurant } from '../lib/types';

const statusPill: Record<OrderView['status'], { label: string; cls: string }> = {
  open: { label: 'Open for joining', cls: 'bg-turmeric/20 text-text' },
  locked: { label: 'Locked', cls: 'bg-leaf/15 text-leaf' },
  failed: { label: 'Not placed', cls: 'bg-chili/15 text-chili' },
  cancelled: { label: 'Cancelled', cls: 'bg-surface-2 text-muted' },
};

/** The group order room: live carts, AI order bar + menu, guardrail checks, split drawer and checkout. */
export function OrderRoomPage() {
  const { id = '' } = useParams();
  const { user } = useAuth();
  const { getOrder, upsert, serverOffset, aiTick } = useLive();
  const { push } = useToasts();
  const navigate = useNavigate();
  const order = getOrder(id);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [showSplit, setShowSplit] = useState(false);
  const [summary, setSummary] = useState<OrderSummary | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.order(id).then(({ order }) => upsert(order)).catch((e: Error) => setLoadError(e.message));
  }, [id, upsert]);

  const restaurantId = order?.restaurant.id;
  useEffect(() => {
    if (!restaurantId) return;
    api.restaurant(restaurantId).then(({ restaurant, menu }) => {
      setRestaurant(restaurant);
      setMenu(menu);
    }).catch(() => undefined);
  }, [restaurantId]);

  // Guardrail checklist: a dry run while open (refreshed as carts change), the final report once locked.
  const cartsKey = useMemo(() => JSON.stringify(order?.participants.map((p) => [p.userId, p.itemsSubtotalPaise, p.maxBudgetPaise])), [order?.participants]);
  const summarySeq = useRef(0);
  useEffect(() => {
    if (!order) return;
    const seq = ++summarySeq.current;
    const t = setTimeout(() => {
      api
        .orderSummary(order.id)
        .then((r) => seq === summarySeq.current && setSummary(r.summary)) // drop answers to superseded requests
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(t);
  }, [order?.id, order?.status, cartsKey, aiTick]); // eslint-disable-line react-hooks/exhaustive-deps

  if (loadError && !order) {
    return (
      <div className="py-16 text-center">
        <p className="font-display text-2xl font-bold">This order isn't available</p>
        <p className="mt-1 text-muted">{loadError}</p>
        <Link to="/" className="mt-4 inline-block underline underline-offset-2">Back to nearby orders</Link>
      </div>
    );
  }
  if (!order || !user) return <p className="py-16 text-center text-muted">Loading the order room…</p>;

  const me = order.participants.find((p) => p.userId === user.id);
  const isCreator = order.creatorId === user.id;
  const people = order.participantCount + (me ? 0 : 1);

  async function act(fn: () => Promise<{ order: OrderView }>, done?: string) {
    setBusy(true);
    try {
      const { order: next } = await fn();
      upsert(next);
      if (done) push('success', done);
    } catch (e) {
      push('error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Link to="/" className="inline-flex items-center gap-1 text-sm text-muted hover:text-text">
        <ArrowLeft size={16} /> Nearby orders
      </Link>
      <header className="mt-3 flex flex-wrap items-start justify-between gap-4 border-b border-rule pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-display text-3xl font-extrabold tracking-tight md:text-4xl">{order.restaurant.name}</h1>
            <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusPill[order.status].cls}`}>{statusPill[order.status].label}</span>
          </div>
          <p className="mt-1 text-muted">
            {isCreator ? 'Your order' : `Started by ${order.creatorName}`}, delivering to {order.block?.name ?? 'the pickup point'}.{' '}
            {order.splitMode === 'equal' ? 'Fees split equally.' : 'Fees split by order size.'}
          </p>
        </div>
        <div className="flex items-center gap-4">
          {order.status === 'open' && <Countdown expiresAt={order.expiresAt} totalSec={order.joinWindowSec} offset={serverOffset} size="lg" />}
          {order.status === 'open' && isCreator && (
            <div className="flex flex-col gap-2">
              <Button variant="primary" disabled={busy} onClick={() => act(() => api.lock(order.id))}>Lock order now</Button>
              <Button variant="danger" disabled={busy} onClick={() => act(() => api.cancel(order.id), 'Order cancelled.')}>Cancel</Button>
            </div>
          )}
        </div>
      </header>

      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <div>
          {order.status === 'open' ? (
            <section aria-labelledby="cart-title">
              <h2 id="cart-title" className="font-display text-xl font-bold">{me ? 'Your cart' : 'Join this order'}</h2>
              {!me && (
                <p className="num mt-1 text-sm">
                  Delivery & fees per person:{' '}
                  <span className="text-muted line-through">{formatINR(order.preview.perPersonNowPaise)}</span>{' '}
                  <span className="font-semibold text-leaf">{formatINR(order.preview.perPersonIfJoinPaise)}</span> if you join.
                </p>
              )}
              <div className="mt-4">
                <CartEditor
                  restaurant={restaurant}
                  menu={menu}
                  aiTarget={{ orderId: order.id }}
                  people={people}
                  initial={me ?? null}
                  submitLabel={me ? 'Save my items' : 'Join & split fee'}
                  onSubmit={async (cart) => {
                    const { order: next } = me ? await api.updateItems(order.id, cart) : await api.join(order.id, cart);
                    upsert(next);
                    push('success', me ? 'Your items are updated.' : `You're in. Your fee share is ${formatINR(next.preview.perPersonNowPaise)} for now.`);
                  }}
                >
                  {me && !isCreator && (
                    <Button variant="danger" disabled={busy} onClick={() => act(() => api.leave(order.id), 'You left the order.').then(() => navigate('/'))}>
                      Leave order
                    </Button>
                  )}
                </CartEditor>
              </div>
            </section>
          ) : (
            <Checkout order={order} meId={user.id} onChange={upsert} />
          )}
        </div>

        <aside className="space-y-8">
          <section aria-labelledby="carts-title">
            <div className="flex items-center justify-between">
              <h2 id="carts-title" className="font-display text-xl font-bold">
                {order.participantCount} {order.participantCount === 1 ? 'person' : 'people'} in
              </h2>
              <Button onClick={() => setShowSplit(true)} disabled={!order.split}>
                <Receipt size={16} /> Split breakdown
              </Button>
            </div>
            <ul className="mt-3 divide-y divide-rule border-y border-rule">
              {order.participants.map((p) => {
                const share = order.split?.shares.find((s) => s.userId === p.userId);
                return (
                  <li key={p.userId} className="py-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="font-medium">
                        {p.userId === user.id ? `${p.userName} (you)` : p.userName}
                        {p.userId === order.creatorId && <span className="ml-2 text-xs text-muted">pays the restaurant</span>}
                        {p.source === 'ai' && <Sparkles size={13} className="ml-1 inline text-muted" aria-label="Ordered with the AI order bar" />}
                      </p>
                      {share && <p className="num text-sm font-semibold">{formatINR(share.totalPaise)}</p>}
                    </div>
                    <ul className="mt-1 space-y-0.5 text-sm text-muted">
                      {p.items.map((i) => {
                        const item = menu.find((m) => m.id === i.menuItemId);
                        return (
                          <li key={i.menuItemId} className="flex items-center gap-2">
                            {item && <VegMark veg={item.isVeg} />}
                            <span className="flex-1">{i.quantity} × {i.name}</span>
                            <span className="num">{formatINR(i.lineTotalPaise)}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                );
              })}
            </ul>
            <p className="num mt-2 text-sm text-muted">
              Shared fees {formatINR(order.fees.sharedFeesTotalPaise)} (delivery {formatINR(order.fees.deliveryFeePaise)}, platform{' '}
              {formatINR(order.fees.platformFeePaise)}, GST {formatINR(order.fees.sharedTaxPaise)}); minimum food order {formatINR(order.restaurant.minOrderPaise)}.
            </p>
          </section>

          {summary && <Checklist summary={summary} />}
        </aside>
      </div>

      {showSplit && <SplitDrawer order={order} onClose={() => setShowSplit(false)} />}
    </div>
  );
}

function Checklist({ summary }: { summary: OrderSummary }) {
  return (
    <section aria-labelledby="checks-title">
      <h2 id="checks-title" className="font-display text-xl font-bold">
        {summary.preview ? 'Checks if the order locked now' : 'Checks when the order locked'}
      </h2>
      <ul className="mt-3 space-y-2 text-sm">
        {summary.checks.map((c) => (
          <li key={c.name} className="flex gap-2">
            {c.passed ? (
              <CheckCircle2 size={18} className="mt-0.5 shrink-0 text-leaf" aria-label="Passed" />
            ) : (
              <CircleAlert size={18} className="mt-0.5 shrink-0 text-chili" aria-label="Needs attention" />
            )}
            <span>{c.message}</span>
          </li>
        ))}
      </ul>
      {summary.preview && <p className="mt-3 text-sm text-muted">{summary.summary}</p>}
    </section>
  );
}

/** Locked / failed / cancelled view: the checkout message and the immutable who-owes-whom settlement. */
function Checkout({ order, meId, onChange }: { order: OrderView; meId: string; onChange(o: OrderView): void }) {
  const { push } = useToasts();
  // Optimistic: the box flips immediately, then settles to the server's answer.
  const [pending, setPending] = useState<{ userId: string; paid: boolean } | null>(null);
  const s = order.settlement;
  const isPayee = s?.payeeId === meId;

  async function toggle(userId: string, paid: boolean) {
    setPending({ userId, paid });
    try {
      const { order: next } = await api.setPayment(order.id, userId, paid ? 'PAID' : 'PENDING');
      onChange(next);
    } catch (e) {
      push('error', (e as Error).message);
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="checkout-title">
      <h2 id="checkout-title" className="font-display text-xl font-bold">
        {order.status === 'locked' ? 'Checkout' : order.status === 'failed' ? 'Order not placed' : 'Order cancelled'}
      </h2>
      {order.summary && (
        <p className="mt-3 rounded-md border-l-4 border-turmeric bg-surface px-4 py-3">
          {order.summary}
          {order.lockReport?.summarySource === 'llm' && <span className="ml-1 text-xs text-muted">(written by AI, every number checked)</span>}
        </p>
      )}

      {s && (
        <>
          <p className="mt-5 text-sm text-muted">
            {s.payeeName} paid the restaurant. Everyone else settles with {isPayee ? 'you' : s.payeeName}; these amounts are fixed.
          </p>
          <table className="num mt-3 w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-normal">Person</th>
                <th className="pb-2 text-right font-normal">Owes</th>
                <th className="pb-2 text-right font-normal">Saved</th>
                <th className="pb-2 text-right font-normal">Paid</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule border-y border-rule">
              {s.rows.map((r) => {
                const canEdit = !r.isPayee && (isPayee || r.userId === meId);
                const paid = pending?.userId === r.userId ? pending.paid : r.status === 'PAID';
                return (
                  <tr key={r.userId}>
                    <td className="py-2.5">
                      {r.userId === meId ? `${r.userName} (you)` : r.userName}
                      {r.isPayee && <span className="ml-2 text-xs text-muted">paid the restaurant</span>}
                    </td>
                    <td className="py-2.5 text-right font-semibold">{formatINR(r.amountPaise)}</td>
                    <td className="py-2.5 text-right text-leaf">{formatINR(r.savingsPaise)}</td>
                    <td className="py-2.5 text-right">
                      {r.isPayee ? (
                        <span className="text-xs text-muted">n/a</span>
                      ) : (
                        <label className="inline-flex cursor-pointer items-center gap-2">
                          <span className={`text-xs ${paid ? 'text-leaf' : 'text-muted'}`}>{paid ? 'PAID' : 'PENDING'}</span>
                          <input type="checkbox" className="h-4 w-4 accent-[#2e7d5b]" checked={paid} disabled={!canEdit || pending?.userId === r.userId}
                            onChange={(e) => void toggle(r.userId, e.target.checked)}
                            aria-label={`${r.userName}'s share paid`} />
                        </label>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="num mt-3 text-sm">
            Collected <span className="font-semibold text-leaf">{formatINR(s.collectedPaise)}</span>, outstanding{' '}
            <span className="font-semibold">{formatINR(s.outstandingPaise)}</span>. The group saved{' '}
            <span className="font-semibold text-leaf">{formatINR(order.totalSavingsPaise)}</span> in fees together.
          </p>
        </>
      )}
      {order.lockReport && order.lockReport.droppedParticipants.length > 0 && (
        <ul className="mt-4 list-disc pl-5 text-sm text-muted">
          {order.lockReport.droppedParticipants.map((d) => <li key={d.userId}>{d.userName} was dropped: {d.reason}.</li>)}
        </ul>
      )}
    </section>
  );
}
