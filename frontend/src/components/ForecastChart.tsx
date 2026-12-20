import { useState } from 'react';
import { formatClock } from '../lib/time';
import type { Prediction } from '../lib/types';

/** 24 hourly bars of join probability. Single series: no legend; the current hour is labelled directly. */
export function ForecastChart({ p }: { p: Prediction }) {
  const [hover, setHover] = useState<number | null>(null);
  const nowHour = Math.floor(p.hourLocal);
  const max = Math.max(10, ...p.hourly.map((h) => h.joinProbabilityPct));
  const W = 288;
  const H = 84;
  const slot = W / 24;
  const bw = Math.min(8, slot - 2);
  const shown = hover ?? nowHour;
  const shownPct = p.hourly[shown]?.joinProbabilityPct ?? 0;

  return (
    <figure className="mt-4 max-w-sm">
      <div className="mb-1 flex items-baseline justify-between text-xs text-muted">
        <span>{hover === null ? 'Now' : formatClock(shown)}</span>
        <span className="num font-semibold text-text">{shownPct}%</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H + 16}`} className="w-full" role="img" aria-label={`Chance someone joins a ${p.windowMin}-minute order, by hour`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={W} y1={H} y2={H} stroke="var(--rule)" strokeWidth={1} />
        {p.hourly.map((h) => {
          const bh = Math.max(2, (h.joinProbabilityPct / max) * (H - 6));
          const x = h.hour * slot + (slot - bw) / 2;
          const isNow = h.hour === nowHour;
          const r = Math.min(4, bw / 2, bh / 2);
          return (
            <g key={h.hour} onMouseEnter={() => setHover(h.hour)}>
              <rect x={h.hour * slot} y={0} width={slot} height={H} fill="transparent" />
              <path
                d={`M${x},${H} v${-(bh - r)} q0,${-r} ${r},${-r} h${bw - 2 * r} q${r},0 ${r},${r} v${bh - r} z`}
                className={isNow ? 'fill-[var(--text)]' : 'fill-[#b8860b] dark:fill-[#edb21c]'}
                opacity={hover !== null && hover !== h.hour ? 0.45 : 1}
              />
            </g>
          );
        })}
        {[0, 6, 12, 18].map((h) => (
          <text key={h} x={h * slot + slot / 2} y={H + 13} textAnchor="middle" className="fill-[var(--muted)] text-[9px]">
            {h === 0 ? '12a' : h === 12 ? '12p' : h < 12 ? `${h}a` : `${h - 12}p`}
          </text>
        ))}
      </svg>
      <figcaption className="text-xs text-muted">Chance someone nearby joins a {p.windowMin}-minute order, by hour. The highlighted bar is now.</figcaption>
      <table className="sr-only">
        <caption>Join probability by hour</caption>
        <tbody>
          {p.hourly.map((h) => (
            <tr key={h.hour}><th scope="row">{formatClock(h.hour)}</th><td>{h.joinProbabilityPct}%</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

