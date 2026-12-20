import type Redis from 'ioredis';
import { isNearby, type Locatable } from './haversine';

export interface PresenceInfo extends Locatable {
  userId: string;
  lastSeen: number;
}

export interface NearbyQuery extends Locatable {
  radiusM: number;
  excludeUserIds?: string[];
}

/** Who is online and where. Backed by Redis GEO + sorted sets in production. */
export interface PresenceStore {
  upsert(userId: string, loc: Locatable): Promise<void>;
  remove(userId: string): Promise<void>;
  get(userId: string): Promise<PresenceInfo | null>;
  findNearby(q: NearbyQuery): Promise<string[]>;
  countOnline(blockId: string): Promise<number>;
  ping(): Promise<boolean>;
}

export class MemoryPresenceStore implements PresenceStore {
  private users = new Map<string, PresenceInfo>();
  constructor(private ttlMs: number, private now: () => number = Date.now) {}

  private alive(p: PresenceInfo) {
    return this.now() - p.lastSeen <= this.ttlMs;
  }
  async upsert(userId: string, loc: Locatable) {
    this.users.set(userId, { userId, ...loc, lastSeen: this.now() });
  }
  async remove(userId: string) {
    this.users.delete(userId);
  }
  async get(userId: string) {
    const p = this.users.get(userId);
    return p && this.alive(p) ? { ...p } : null;
  }
  async findNearby(q: NearbyQuery) {
    const exclude = new Set(q.excludeUserIds ?? []);
    return [...this.users.values()]
      .filter((p) => this.alive(p) && !exclude.has(p.userId) && isNearby(q, p, q.radiusM))
      .map((p) => p.userId);
  }
  async countOnline(blockId: string) {
    return [...this.users.values()].filter((p) => this.alive(p) && p.blockId === blockId).length;
  }
  async ping() {
    return true;
  }
}

const K = {
  geo: 'presence:geo',
  seen: 'presence:seen',
  block: (id: string) => `presence:block:${id}`,
  user: (id: string) => `presence:user:${id}`,
};

/**
 * Redis layout:
 *  presence:geo            GEO  userId -> lng/lat          (GEOSEARCH BYRADIUS)
 *  presence:block:{block}  ZSET userId -> lastSeen ms      (same-hostel lookup, cheap ZCOUNT for the predictor)
 *  presence:seen           ZSET userId -> lastSeen ms      (filters stale GEO members)
 *  presence:user:{id}      HASH blockId/lat/lng (EXPIRE ttl)
 * Stale members are pruned lazily with ZREMRANGEBYSCORE to keep command counts low on free tiers.
 */
export class RedisPresenceStore implements PresenceStore {
  constructor(private redis: Redis, private ttlSec: number) {}

  private cutoff() {
    return Date.now() - this.ttlSec * 1000;
  }

  async upsert(userId: string, loc: Locatable) {
    const now = Date.now();
    const prevBlock = await this.redis.hget(K.user(userId), 'blockId');
    const m = this.redis.multi();
    if (prevBlock && prevBlock !== loc.blockId) m.zrem(K.block(prevBlock), userId);
    if (loc.blockId) m.zadd(K.block(loc.blockId), now, userId);
    if (loc.lat != null && loc.lng != null) m.geoadd(K.geo, loc.lng, loc.lat, userId);
    else m.zrem(K.geo, userId);
    m.zadd(K.seen, now, userId);
    m.hset(K.user(userId), { blockId: loc.blockId ?? '', lat: loc.lat ?? '', lng: loc.lng ?? '' });
    m.expire(K.user(userId), this.ttlSec);
    await m.exec();
  }

  async remove(userId: string) {
    const prevBlock = await this.redis.hget(K.user(userId), 'blockId');
    const m = this.redis.multi().zrem(K.geo, userId).zrem(K.seen, userId).del(K.user(userId));
    if (prevBlock) m.zrem(K.block(prevBlock), userId);
    await m.exec();
  }

  async get(userId: string) {
    const [h, seen] = await Promise.all([this.redis.hgetall(K.user(userId)), this.redis.zscore(K.seen, userId)]);
    if (!h || Object.keys(h).length === 0 || !seen) return null;
    return {
      userId,
      blockId: h.blockId || null,
      lat: h.lat ? Number(h.lat) : null,
      lng: h.lng ? Number(h.lng) : null,
      lastSeen: Number(seen),
    };
  }

  async findNearby(q: NearbyQuery) {
    const cutoff = this.cutoff();
    const found = new Set<string>();
    if (q.blockId) {
      await this.redis.zremrangebyscore(K.block(q.blockId), '-inf', cutoff);
      for (const id of await this.redis.zrangebyscore(K.block(q.blockId), cutoff, '+inf')) found.add(id);
    }
    if (q.lat != null && q.lng != null) {
      const ids = (await this.redis.geosearch(K.geo, 'FROMLONLAT', q.lng, q.lat, 'BYRADIUS', q.radiusM, 'm')) as string[];
      if (ids.length) {
        const scores = await this.redis.zmscore(K.seen, ...ids);
        ids.forEach((id, i) => {
          const s = scores[i];
          if (s != null && Number(s) >= cutoff) found.add(id);
        });
      }
    }
    for (const ex of q.excludeUserIds ?? []) found.delete(ex);
    return [...found];
  }

  async countOnline(blockId: string) {
    return this.redis.zcount(K.block(blockId), this.cutoff(), '+inf');
  }

  async ping() {
    try {
      return (await this.redis.ping()) === 'PONG';
    } catch {
      return false;
    }
  }
}
