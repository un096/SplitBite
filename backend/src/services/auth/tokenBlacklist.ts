import type Redis from 'ioredis';
import { logger } from '../../utils/logger';

/**
 * Revoked access tokens (by jti) until they would have expired anyway. Access tokens live
 * 15 minutes, so this set stays tiny. Redis makes a logout visible to every API instance.
 */
export interface TokenBlacklist {
  add(jti: string, ttlSec: number): Promise<void>;
  has(jti: string): Promise<boolean>;
}

export class MemoryTokenBlacklist implements TokenBlacklist {
  private entries = new Map<string, number>();
  constructor(private now: () => number = Date.now) {}
  async add(jti: string, ttlSec: number) {
    if (ttlSec <= 0) return;
    this.entries.set(jti, this.now() + ttlSec * 1000);
    if (this.entries.size > 10_000) {
      for (const [k, exp] of this.entries) if (exp <= this.now()) this.entries.delete(k);
    }
  }
  async has(jti: string) {
    const exp = this.entries.get(jti);
    if (exp === undefined) return false;
    if (exp <= this.now()) {
      this.entries.delete(jti);
      return false;
    }
    return true;
  }
}

export class RedisTokenBlacklist implements TokenBlacklist {
  constructor(private redis: Redis) {}
  async add(jti: string, ttlSec: number) {
    if (ttlSec > 0) await this.redis.set(`bl:${jti}`, '1', 'EX', Math.ceil(ttlSec));
  }
  async has(jti: string) {
    try {
      return (await this.redis.exists(`bl:${jti}`)) === 1;
    } catch (err) {
      // Fail open: a Redis outage should not log everyone out. Refresh tokens are revoked in
      // Postgres, so a logged-out session still dies within one access-token lifetime.
      logger.warn({ err }, 'token blacklist unavailable');
      return false;
    }
  }
}
