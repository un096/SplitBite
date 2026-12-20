import type { NextFunction, Request, Response } from 'express';
import type Redis from 'ioredis';
import { tooManyRequests } from '../utils/errors';
import { logger } from '../utils/logger';

export interface RateLimitStore {
  /** Count one hit in the current fixed window; returns the count and ms until the window resets. */
  hit(key: string, windowMs: number): Promise<{ count: number; resetMs: number }>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private windows = new Map<string, { count: number; resetAt: number }>();
  async hit(key: string, windowMs: number) {
    const now = Date.now();
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, w);
    }
    w.count += 1;
    if (this.windows.size > 10_000) {
      for (const [k, v] of this.windows) if (v.resetAt <= now) this.windows.delete(k);
    }
    return { count: w.count, resetMs: w.resetAt - now };
  }
}

/** Fixed window in Redis: INCR + PEXPIRE in one MULTI (2 commands per request, friendly to Upstash's free tier). */
export class RedisRateLimitStore implements RateLimitStore {
  constructor(private redis: Redis) {}
  async hit(key: string, windowMs: number) {
    const now = Date.now();
    const bucket = Math.floor(now / windowMs);
    const k = `rl:${key}:${bucket}`;
    const res = await this.redis.multi().incr(k).pexpire(k, windowMs).exec();
    const count = Number(res?.[0]?.[1] ?? 1);
    return { count, resetMs: (bucket + 1) * windowMs - now };
  }
}

export function rateLimit(opts: { store: RateLimitStore; name: string; limit: number; windowMs: number; key: (req: Request) => string }) {
  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { count, resetMs } = await opts.store.hit(`${opts.name}:${opts.key(req)}`, opts.windowMs);
      res.setHeader('RateLimit-Limit', String(opts.limit));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, opts.limit - count)));
      res.setHeader('RateLimit-Reset', String(Math.ceil(resetMs / 1000)));
      if (count > opts.limit) return next(tooManyRequests(Math.ceil(resetMs / 1000)));
      next();
    } catch (err) {
      // Fail open: a Redis blip should not take the API down.
      logger.warn({ err }, 'rate limiter unavailable, allowing request');
      next();
    }
  };
}
