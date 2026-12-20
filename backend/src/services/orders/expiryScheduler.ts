import { logger } from '../../utils/logger';
import type { OrderTimerStore } from './orderTimers';

/**
 * Locks orders when their join window ends. Three layers, cheapest and most precise first:
 *  1. an in-process setTimeout per order (fires on time on the instance that created the order)
 *  2. the Redis countdown queue, polled every LOCK_QUEUE_POLL_MS (any instance, survives restarts)
 *  3. a Postgres sweep every LOCK_SWEEP_INTERVAL_MS (source of truth; catches anything else)
 * Locking is idempotent, so the same order being fired by more than one layer is harmless.
 */
export class ExpiryScheduler {
  private timeouts = new Map<string, NodeJS.Timeout>();
  private inFlight = new Set<string>();
  private intervals: NodeJS.Timeout[] = [];

  constructor(
    private deps: {
      timers: OrderTimerStore;
      listDueFromDb: (now: Date) => Promise<string[]>;
      lock: (orderId: string) => Promise<unknown>;
      queuePollMs: number;
      dbSweepMs: number;
    },
  ) {}

  async schedule(orderId: string, expiresAt: Date): Promise<void> {
    this.clearTimeout(orderId);
    const delay = Math.max(0, expiresAt.getTime() - Date.now()) + 25;
    const t = setTimeout(() => void this.fire(orderId), delay);
    t.unref?.();
    this.timeouts.set(orderId, t);
    try {
      await this.deps.timers.arm(orderId, expiresAt);
    } catch (err) {
      logger.warn({ err, orderId }, 'could not arm countdown in redis; in-process timer and db sweep still cover it');
    }
  }

  async cancel(orderId: string): Promise<void> {
    this.clearTimeout(orderId);
    await this.deps.timers.disarm(orderId).catch((err) => logger.warn({ err, orderId }, 'disarm failed'));
  }

  start(): void {
    if (this.intervals.length) return;
    const every = (ms: number, fn: () => Promise<void>) => {
      const i = setInterval(() => void fn(), ms);
      i.unref?.();
      this.intervals.push(i);
    };
    every(this.deps.queuePollMs, () => this.pollQueue());
    every(this.deps.dbSweepMs, () => this.sweepDb());
    void this.sweepDb();
  }

  stop(): void {
    for (const i of this.intervals) clearInterval(i);
    this.intervals = [];
    for (const t of this.timeouts.values()) clearTimeout(t);
    this.timeouts.clear();
  }

  async pollQueue(): Promise<void> {
    try {
      const due = await this.deps.timers.due(new Date());
      await Promise.all(due.map((id) => this.fire(id)));
    } catch (err) {
      logger.error({ err }, 'countdown queue poll failed');
    }
  }

  async sweepDb(): Promise<void> {
    try {
      const due = await this.deps.listDueFromDb(new Date());
      await Promise.all(due.map((id) => this.fire(id)));
    } catch (err) {
      logger.error({ err }, 'expiry sweep failed');
    }
  }

  private clearTimeout(orderId: string) {
    const t = this.timeouts.get(orderId);
    if (t) clearTimeout(t);
    this.timeouts.delete(orderId);
  }

  private async fire(orderId: string): Promise<void> {
    this.clearTimeout(orderId);
    if (this.inFlight.has(orderId)) return;
    this.inFlight.add(orderId);
    try {
      await this.deps.lock(orderId);
      await this.deps.timers.disarm(orderId).catch(() => undefined);
    } catch (err) {
      logger.error({ err, orderId }, 'failed to lock expired order');
    } finally {
      this.inFlight.delete(orderId);
    }
  }
}
