import Redis from 'ioredis';
import type { Env } from './config/env';
import { createMemoryDataLayer } from './data/memory/memoryStore';
import { createPgDataLayer } from './data/postgres/pgStore';
import type { DataLayer } from './data/types';
import { runMigrations } from './db/migrate';
import { createPool } from './db/pool';
import { seedCatalog, seedDemoUsers } from './db/seed';
import { MemoryRateLimitStore, RedisRateLimitStore, type RateLimitStore } from './middleware/rateLimit';
import { DisabledLlmClient, OpenAICompatibleClient, type LlmClient } from './services/ai/llmClient';
import { AiObservability } from './services/ai/observability';
import { MemoryTokenBlacklist, RedisTokenBlacklist, type TokenBlacklist } from './services/auth/tokenBlacklist';
import { AuthService } from './services/authService';
import { MemoryPresenceStore, RedisPresenceStore, type PresenceStore } from './services/geo/presence';
import { ExpiryScheduler } from './services/orders/expiryScheduler';
import { OrderCoordinator } from './services/orders/orderCoordinator';
import { OrderEvents } from './services/orders/orderEvents';
import { MemoryOrderTimers, RedisOrderTimers, type OrderTimerStore } from './services/orders/orderTimers';
import { OrderService } from './services/orders/orderService';
import { OrderViews } from './services/orders/orderView';
import { logger } from './utils/logger';

export interface Container {
  env: Env;
  data: DataLayer;
  redis: Redis | null;
  presence: PresenceStore;
  rateLimitStore: RateLimitStore;
  blacklist: TokenBlacklist;
  timers: OrderTimerStore;
  llm: LlmClient;
  observability: AiObservability;
  events: OrderEvents;
  auth: AuthService;
  views: OrderViews;
  orders: OrderService;
  coordinator: OrderCoordinator;
  scheduler: ExpiryScheduler;
  close(): Promise<void>;
}

export interface ContainerOverrides {
  data?: DataLayer;
  presence?: PresenceStore;
  rateLimitStore?: RateLimitStore;
  blacklist?: TokenBlacklist;
  timers?: OrderTimerStore;
  llm?: LlmClient;
  now?: () => Date;
}

function createRedis(url: string): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 2,
    enableAutoPipelining: true,
    // Upstash / Aiven Valkey use TLS via rediss:// URLs; ioredis handles that from the URL.
  });
  redis.on('error', (err) => logger.error({ err: err.message }, 'redis error'));
  return redis;
}

export async function buildContainer(env: Env, overrides: ContainerOverrides = {}): Promise<Container> {
  // ---- data
  let data = overrides.data;
  if (!data) {
    if (env.DATABASE_URL) {
      const pool = createPool(env);
      if (env.RUN_MIGRATIONS) await runMigrations(pool);
      if (env.SEED_CATALOG) await seedCatalog(pool);
      data = createPgDataLayer(pool);
    } else {
      logger.warn('DATABASE_URL not set: using in-memory data driver (data is lost on restart)');
      data = createMemoryDataLayer();
    }
  }
  if (env.SEED_DEMO_USERS) await seedDemoUsers(data);

  // ---- redis-backed stores
  const redis = !overrides.presence && env.REDIS_URL ? createRedis(env.REDIS_URL) : null;
  if (!redis && !overrides.presence) logger.warn('REDIS_URL not set: presence and rate limits are in-process only');
  const presence = overrides.presence ?? (redis ? new RedisPresenceStore(redis, env.PRESENCE_TTL_SEC) : new MemoryPresenceStore(env.PRESENCE_TTL_SEC * 1000));
  const rateLimitStore = overrides.rateLimitStore ?? (redis ? new RedisRateLimitStore(redis) : new MemoryRateLimitStore());
  const blacklist = overrides.blacklist ?? (redis ? new RedisTokenBlacklist(redis) : new MemoryTokenBlacklist());
  const timers = overrides.timers ?? (redis ? new RedisOrderTimers(redis) : new MemoryOrderTimers());

  // ---- AI
  const llm =
    overrides.llm ??
    (env.LLM_API_KEY
      ? new OpenAICompatibleClient({ apiKey: env.LLM_API_KEY, baseURL: env.LLM_BASE_URL, model: env.LLM_MODEL, reasoningEffort: env.LLM_REASONING_EFFORT })
      : new DisabledLlmClient());
  if (!llm.enabled) logger.warn('LLM_API_KEY not set: AI features run on deterministic fallbacks');
  const observability = new AiObservability(data.aiEvents);

  // ---- domain
  const events = new OrderEvents();
  const views = new OrderViews(data.catalog, { sharedTaxBps: env.SHARED_TAX_BPS, foodTaxBps: env.FOOD_TAX_BPS });
  const coordinator = new OrderCoordinator({
    data, events, views, llm, observability,
    summaryTimeoutMs: env.LLM_SUMMARY_TIMEOUT_MS,
    summaryEnabled: env.LLM_SUMMARY_ENABLED,
    now: overrides.now,
  });
  const orders = new OrderService({
    data, presence, events, views, coordinator, now: overrides.now,
    config: {
      sharedTaxBps: env.SHARED_TAX_BPS,
      foodTaxBps: env.FOOD_TAX_BPS,
      maxParticipants: env.MAX_PARTICIPANTS,
      minJoinWindowSec: env.MIN_JOIN_WINDOW_SEC,
      maxJoinWindowSec: env.MAX_JOIN_WINDOW_SEC,
      defaultRadiusM: env.DEFAULT_RADIUS_M,
    },
  });
  const scheduler = new ExpiryScheduler({
    timers,
    listDueFromDb: (now) => data!.orders.listDueForLock(now),
    lock: (id) => coordinator.lock(id, 'timer'),
    queuePollMs: env.LOCK_QUEUE_POLL_MS,
    dbSweepMs: env.LOCK_SWEEP_INTERVAL_MS,
  });
  orders.setScheduler(scheduler);
  const auth = new AuthService(data, blacklist, {
    jwtSecret: env.JWT_SECRET,
    accessTtl: env.JWT_ACCESS_TTL,
    refreshTtlDays: env.JWT_REFRESH_TTL_DAYS,
  });

  return {
    env, data, redis, presence, rateLimitStore, blacklist, timers, llm, observability, events, auth, views, orders, coordinator, scheduler,
    async close() {
      scheduler.stop();
      await data!.close().catch(() => undefined);
      if (redis) await redis.quit().catch(() => undefined);
    },
  };
}
