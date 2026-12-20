import { X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { useLive } from '../lib/live';
import { formatINR } from '../lib/money';
import { Countdown } from './Countdown';

/** Ticket-shaped popup shown when someone nearby starts an order. Prices update live as people join. */
export function JoinPopups() {
  const { popups, dismissPopup, getOrder, serverOffset } = useLive();
  const navigate = useNavigate();
  const { user } = useAuth();
  const visible = popups
    .map((p) => ({ p, order: getOrder(p.order.id) ?? p.order }))
    .filter(({ order }) => order.status === 'open' && !order.participants.some((x) => x.userId === user?.id));

  if (visible.length === 0) return null;
  return (
    <div className="fixed bottom-4 left-4 z-40 flex w-[min(400px,calc(100vw-2rem))] flex-col-reverse gap-3" aria-live="assertive">
      {visible.map(({ order }) => (
        <article key={order.id} className="ticket anim-popup bg-ink px-6 py-4 text-[#f2f4ef] shadow-2xl" aria-label={`${order.creatorName} is ordering from ${order.restaurant.name}`}>
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm text-[#b9c2cf]">{order.creatorName} is ordering nearby</p>
              <h2 className="truncate font-display text-xl font-bold">{order.restaurant.name}</h2>
            </div>
            <button onClick={() => dismissPopup(order.id)} className="rounded p-1 text-[#b9c2cf] hover:text-white" aria-label="Not now">
              <X size={18} />
            </button>
          </div>
          <div className="mt-3 flex items-end justify-between gap-4 border-t border-dashed border-white/25 pt-3">
            <p className="num text-sm leading-snug">
              Delivery & fees per person
              <br />
              <span className="text-[#b9c2cf] line-through">{formatINR(order.preview.perPersonNowPaise)}</span>{' '}
              <span className="font-display text-2xl font-bold text-turmeric">{formatINR(order.preview.perPersonIfJoinPaise)}</span>
              <span className="text-[#b9c2cf]"> if you join</span>
            </p>
            <span className="[&_*]:!text-[#f2f4ef]">
              <Countdown expiresAt={order.expiresAt} totalSec={order.joinWindowSec} offset={serverOffset} />
            </span>
          </div>
          <div className="mt-4 flex gap-2">
            <button onClick={() => {
                dismissPopup(order.id);
                navigate(`/orders/${order.id}`);
              }} className="flex-1 rounded-md bg-turmeric px-4 py-2 text-sm font-semibold text-ink hover:brightness-95">
              Join & split fee
            </button>
            <button onClick={() => dismissPopup(order.id)} className="rounded-md px-4 py-2 text-sm text-[#b9c2cf] hover:bg-white/10 hover:text-white">
              Not now
            </button>
          </div>
        </article>
      ))}
    </div>
  );
}
