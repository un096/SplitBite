import type Redis from 'ioredis';

/**
 * Durable countdown queue for open orders.
 *   Redis: ZSET `orders:expiring` (score = expiresAt ms) + `order:active:{id}` keys with a PX TTL equal
 *          to the remaining join window. Any API instance can pick up due orders, and the TTL key
 *          answers "is this order still counting down?" without touching Postgres.
 *   Memory: the same contract in-process for local dev and tests.
 */
export interface OrderTimerStore {
  arm(orderId: string, expiresAt: Date): Promise<void>;
  disarm(orderId: string): Promise<void>;
  /** Order ids whose countdown has reached zero. */
  due(now: Date, limit?: number): Promise<string[]>;
  /** Milliseconds left on the countdown, or null when the order is not counting down. */
  remainingMs(orderId: string): Promise<number | null>;
}

export class MemoryOrderTimers implements OrderTimerStore {
  private timers = new Map<string, number>();
  async arm(orderId: string, expiresAt: Date) {
    this.timers.set(orderId, expiresAt.getTime());
  }
  async disarm(orderId: string) {
    this.timers.delete(orderId);
  }
  async due(now: Date, limit = 100) {
    return [...this.timers.entries()]
      .filter(([, at]) => at <= now.getTime())
      .sort((a, b) => a[1] - b[1])
      .slice(0, limit)
      .map(([id]) => id);
  }
  async remainingMs(orderId: string) {
    const at = this.timers.get(orderId);
    if (at === undefined) return null;
    return Math.max(0, at - Date.now());
  }
}

const QUEUE = 'orders:expiring';
const activeKey = (id: string) => `order:active:${id}`;

export class RedisOrderTimers implements OrderTimerStore {
  constructor(private redis: Redis) {}
  async arm(orderId: string, expiresAt: Date) {
    const ttl = Math.max(1, expiresAt.getTime() - Date.now());
    await this.redis.multi().zadd(QUEUE, expiresAt.getTime(), orderId).set(activeKey(orderId), '1', 'PX', ttl).exec();
  }
  async disarm(orderId: string) {
    await this.redis.multi().zrem(QUEUE, orderId).del(activeKey(orderId)).exec();
  }
  async due(now: Date, limit = 100) {
    return this.redis.zrangebyscore(QUEUE, '-inf', now.getTime(), 'LIMIT', 0, limit);
  }
  async remainingMs(orderId: string) {
    const ms = await this.redis.pttl(activeKey(orderId));
    return ms >= 0 ? ms : null;
  }
}
