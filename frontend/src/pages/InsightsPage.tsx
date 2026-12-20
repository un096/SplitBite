import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useLive } from '../lib/live';
import { formatINR } from '../lib/money';
import type { AiMetrics, SavingsStats } from '../lib/types';

const featureName: Record<string, string> = {
  parse_order: 'Order bar (LLM)',
  join_predict: 'Join forecast',
  lock_summary: 'Checkout message (LLM)',
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** AI observability (from ai_events) and the money SplitBite saved students. */
export function InsightsPage() {
  const { aiTick } = useLive();
  const [metrics, setMetrics] = useState<AiMetrics | null>(null);
  const [savings, setSavings] = useState<SavingsStats | null>(null);
  const [llm, setLlm] = useState<{ enabled: boolean; model: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api
        .metrics()
        .then((r) => {
          setMetrics(r.metrics);
          setSavings(r.savings);
          setLlm(r.llm);
          setError(null);
        })
        .catch((e: Error) => setError(e.message));
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [aiTick]);

  const maxBlock = Math.max(1, ...(savings?.byBlock.map((b) => b.totalSavedPaise) ?? [1]));

  return (
    <div className="space-y-12">
      <section aria-labelledby="savings-title">
        <h1 id="savings-title" className="font-display text-4xl font-extrabold tracking-tight">Money saved, last 30 days</h1>
        {error && <p className="mt-2 text-chili">{error}</p>}
        {savings && (
          <>
            <p className="num mt-4 font-display text-6xl font-extrabold leading-none text-leaf">{formatINR(savings.totalSavedPaise)}</p>
            <p className="mt-2 text-muted">
              in delivery and platform fees students didn't pay twice, across {savings.lockedOrders} locked {savings.lockedOrders === 1 ? 'order' : 'orders'} and{' '}
              {savings.participants} {savings.participants === 1 ? 'cart' : 'carts'} (average group of {savings.avgGroupSize}).
            </p>
            {savings.byBlock.length > 0 && (
              <ul className="mt-6 max-w-xl space-y-3" aria-label="Savings by hostel zone">
                {savings.byBlock.map((b) => (
                  <li key={b.blockId ?? 'none'}>
                    <div className="flex justify-between text-sm">
                      <span>{b.blockName}</span>
                      <span className="num font-semibold">{formatINR(b.totalSavedPaise)}</span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-surface-2">
                      <div className="h-2 rounded-full bg-leaf" style={{ width: `${(b.totalSavedPaise / maxBlock) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>

      <section aria-labelledby="health-title">
        <h2 id="health-title" className="font-display text-2xl font-bold">AI health, last 24 hours</h2>
        <p className="mt-1 text-sm text-muted">
          {llm?.enabled ? `LLM: ${llm.model}. Timeouts: 6 s for orders.` : 'No LLM key set, so every AI call uses its deterministic fallback.'}
        </p>
        {metrics && metrics.features.length > 0 ? (
          <table className="num mt-4 w-full max-w-3xl text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="pb-2 font-normal">Feature</th>
                <th className="pb-2 text-right font-normal">Calls</th>
                <th className="pb-2 text-right font-normal">Latency p50 / p95</th>
                <th className="pb-2 text-right font-normal">Schema valid</th>
                <th className="pb-2 text-right font-normal">Fallback rate</th>
                <th className="pb-2 pl-4 font-normal">Top error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule border-y border-rule">
              {metrics.features.map((f) => (
                <tr key={f.feature}>
                  <td className="py-2">{featureName[f.feature] ?? f.feature}</td>
                  <td className="py-2 text-right">{f.calls}</td>
                  <td className="py-2 text-right">{f.p50LatencyMs} / {f.p95LatencyMs} ms</td>
                  <td className="py-2 text-right">{f.calls > 0 && f.topErrors[0]?.reason.startsWith('llm_disabled') && f.fallbackRate === 1 ? 'n/a' : pct(f.schemaValidRate)}</td>
                  <td className={`py-2 text-right ${f.fallbackRate > 0.2 ? 'text-chili' : ''}`}>{pct(f.fallbackRate)}</td>
                  <td className="truncate py-2 pl-4 text-muted">{f.topErrors[0]?.reason ?? 'none'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-4 text-sm text-muted">No AI calls yet. Describe an order in the order bar to see one logged here.</p>
        )}
      </section>

      {metrics && metrics.recent.length > 0 && (
        <section aria-labelledby="recent-title">
          <h2 id="recent-title" className="font-display text-2xl font-bold">Recent AI calls</h2>
          <ul className="mt-3 max-w-3xl divide-y divide-rule border-y border-rule text-sm">
            {metrics.recent.map((e) => (
              <li key={e.id} className="grid grid-cols-[1fr_auto] gap-x-4 py-2.5">
                <span className="font-medium">{featureName[e.feature] ?? e.feature}</span>
                <span className="num text-muted">
                  {e.latencyMs} ms{e.promptTokens != null ? `, ${e.promptTokens} prompt tokens` : ''}
                </span>
                <span className="text-xs">
                  {e.errorReason?.startsWith('llm_disabled') ? (
                    <span className="text-muted">Skipped: no API key</span>
                  ) : (
                    <span className={e.schemaValid ? 'text-leaf' : 'text-chili'}>{e.schemaValid ? 'Schema valid' : 'Schema invalid'}</span>
                  )}
                  {e.fallbackTriggered && <span className="ml-3 text-muted">Fell back</span>}
                  <span className="ml-3 text-muted">{e.model}</span>
                </span>
                <span className="num text-xs text-muted">{new Date(e.createdAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}</span>
                {e.errorReason && <span className="col-span-2 truncate text-xs text-muted" title={e.errorReason}>{e.errorReason}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
