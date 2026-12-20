import { Sparkles, X } from 'lucide-react';
import { useEffect } from 'react';
import { useAuth } from '../lib/auth';
import { formatINR } from '../lib/money';
import type { OrderView, ParticipantShare } from '../lib/types';

function Row({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? 'font-semibold' : ''} ${muted ? 'opacity-70' : ''}`}>
      <span>{label}</span>
      <span className="num">{value}</span>
    </div>
  );
}

/** The split breakdown, printed like a thermal receipt. Every number comes from the server's integer-paise split. */
export function SplitDrawer({ order, onClose }: { order: OrderView; onClose(): void }) {
  const { user } = useAuth();
  const split = order.split;
  const shareOf = (uid: string): ParticipantShare | undefined => split?.shares.find((s) => s.userId === uid);
  const mine = user ? shareOf(user.id) : undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/40" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" aria-labelledby="drawer-title" className="anim-drawer flex h-full w-full max-w-md flex-col bg-bg shadow-2xl">
        <header className="flex items-start gap-3 border-b border-rule px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id="drawer-title" className="font-display text-2xl font-bold">Split breakdown</h2>
            <p className="text-sm text-muted">
              {order.status === 'open' ? 'Live: changes as people join or edit their carts.' : 'Final: fixed when the order locked.'}
            </p>
          </div>
          <button onClick={onClose} className="rounded p-1 text-muted hover:text-text" aria-label="Close">
            <X size={20} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-6">
          {mine && mine.savingsPaise > 0 && (
            <p className="mb-5 text-sm">
              You save <span className="num font-display text-2xl font-bold text-leaf">{formatINR(mine.savingsPaise)}</span> on fees compared to ordering alone.
            </p>
          )}
          <div className="receipt px-5 py-7 text-[13.5px] leading-relaxed shadow-sm">
            <p className="text-center font-display text-lg font-bold">{order.restaurant.name}</p>
            <p className="text-center text-xs opacity-70">
              Group order for {order.participantCount} {order.participantCount === 1 ? 'person' : 'people'}, to {order.block?.name ?? 'pickup point'}
            </p>

            {order.participants.map((p) => {
              const s = shareOf(p.userId);
              return (
                <section key={p.userId} className="receipt-rule mt-4 pt-3">
                  <p className="mb-1 flex items-center gap-1.5 font-semibold">
                    {p.userId === user?.id ? `${p.userName} (you)` : p.userName}
                    {p.userId === order.creatorId && <span className="text-xs font-normal opacity-70">pays the restaurant</span>}
                    {p.source === 'ai' && <Sparkles size={13} aria-label="Ordered with the AI order bar" />}
                  </p>
                  {p.items.map((i) => (
                    <Row key={i.menuItemId} label={`${i.quantity} × ${i.name}`} value={formatINR(i.lineTotalPaise)} />
                  ))}
                  {s && (
                    <>
                      <Row label="GST on food" value={formatINR(s.foodTaxPaise)} muted />
                      <Row label="Share of delivery" value={formatINR(s.deliveryFeeSharePaise)} muted />
                      <Row label="Share of platform fee" value={formatINR(s.platformFeeSharePaise)} muted />
                      <Row label="Share of GST on fees" value={formatINR(s.sharedTaxSharePaise)} muted />
                      {s.tipPaise > 0 && <Row label="Tip" value={formatINR(s.tipPaise)} muted />}
                      <Row label="Pays" value={formatINR(s.totalPaise)} strong />
                    </>
                  )}
                </section>
              );
            })}

            {split && (
              <section className="receipt-rule mt-4 pt-3">
                <Row label="Food" value={formatINR(split.itemsTotalPaise)} />
                <Row label="GST on food" value={formatINR(split.foodTaxTotalPaise)} />
                <Row label="Delivery" value={formatINR(split.deliveryFeePaise)} />
                <Row label="Platform fee" value={formatINR(split.platformFeePaise)} />
                <Row label="GST on fees" value={formatINR(split.sharedTaxPaise)} />
                {split.tipsTotalPaise > 0 && <Row label="Tips" value={formatINR(split.tipsTotalPaise)} />}
                <div className="receipt-rule mt-2 pt-2">
                  <Row label="Total" value={formatINR(split.grandTotalPaise)} strong />
                </div>
                <p className="mt-3 text-center text-xs opacity-70">
                  {formatINR(split.sharedFeesTotalPaise)} in shared fees, split {split.mode === 'equal' ? `${split.participantCount} ways` : 'by order size'}. Shares add up to the paisa.
                </p>
              </section>
            )}
            {!split && order.status !== 'open' && <p className="receipt-rule mt-4 pt-3 text-center">{order.lockReport?.reason ?? order.summary}</p>}
          </div>
        </div>
      </aside>
    </div>
  );
}
