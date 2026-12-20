import { useNow } from '../hooks/useNow';
import { formatCountdown } from '../lib/time';

/** Server-time countdown with a draining bar. Turns chili-red in the last 30 seconds. */
export function Countdown({ expiresAt, totalSec, offset, size = 'md' }: { expiresAt: string; totalSec: number; offset: number; size?: 'md' | 'lg' }) {
  const now = useNow(500) + offset;
  const left = new Date(expiresAt).getTime() - now;
  const frac = Math.max(0, Math.min(1, left / (totalSec * 1000)));
  const urgent = left <= 30_000;
  return (
    <span className="inline-flex flex-col items-end gap-1" aria-live="off">
      <span
        className={`num font-display font-bold leading-none ${size === 'lg' ? 'text-4xl' : 'text-2xl'} ${urgent ? 'text-chili' : 'text-text'}`}
        aria-label={left > 0 ? `${formatCountdown(left)} left to join` : 'Join window closed'}
      >
        {left > 0 ? formatCountdown(left) : 'Locking'}
      </span>
      <span className="h-1 w-20 overflow-hidden rounded-full bg-surface-2" aria-hidden>
        <span className={`block h-full rounded-full ${urgent ? 'bg-chili' : 'bg-turmeric'}`} style={{ width: `${frac * 100}%` }} />
      </span>
    </span>
  );
}
