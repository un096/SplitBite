import 'dotenv/config';
import { z } from 'zod';

/** Accepts "true"/"false"/"1"/"0"; anything unset falls back to `def`. */
const bool = (def: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => (v === undefined ? def : v === 'true' || v === '1'));

const int = (def: number, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max).default(def);

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(4000, 1, 65535),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  APP_VERSION: z.string().default('2.0.0'),

  JWT_SECRET: z.string().min(16).default('dev-only-secret-change-me-please'),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: int(14, 1, 90),

  // Infrastructure. Unset => in-memory drivers (dev/test only unless ALLOW_MEMORY_DRIVERS=true)
  DATABASE_URL: z.string().optional(),
  DATABASE_SSL: bool(false),
  /** PEM of the provider's CA (Aiven: "CA certificate" on the service page). Enables full TLS verification. */
  DATABASE_CA_CERT: z.string().optional(),
  DATABASE_POOL_MAX: int(10, 1, 100),
  REDIS_URL: z.string().optional(),
  SOCKET_REDIS_ADAPTER: bool(false),
  ALLOW_MEMORY_DRIVERS: bool(false),
  RUN_MIGRATIONS: bool(true),
  SEED_CATALOG: bool(true),
  SEED_DEMO_USERS: bool(true),

  // Order engine
  APP_TIMEZONE: z.string().default('Asia/Kolkata'),
  DEFAULT_RADIUS_M: int(300, 50, 5000),
  MIN_JOIN_WINDOW_SEC: int(180, 30),
  MAX_JOIN_WINDOW_SEC: int(600, 60),
  MAX_PARTICIPANTS: int(10, 2, 50),
  SHARED_TAX_BPS: int(1800, 0, 10000), // GST on delivery + platform fee
  FOOD_TAX_BPS: int(500, 0, 10000), // GST on food, charged per person
  // Redis countdown queue poll (cross-instance) and Postgres safety sweep. In-process timers fire on time;
  // these only catch orders whose timer was lost to a restart. Kept slow to respect Upstash's free quota.
  LOCK_QUEUE_POLL_MS: int(10000, 500),
  LOCK_SWEEP_INTERVAL_MS: int(60000, 500),
  PRESENCE_TTL_SEC: int(180, 30),

  // AI layer (any OpenAI-compatible provider: Gemini, Groq, OpenAI, local)
  LLM_API_KEY: z.string().optional(),
  LLM_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta/openai/'),
  LLM_MODEL: z.string().default('gemini-3.8-flash'),
  LLM_REASONING_EFFORT: z.enum(['none', 'minimal', 'low', 'medium', 'high']).optional(),
  LLM_PARSE_TIMEOUT_MS: int(6000, 500, 60000),
  LLM_SUMMARY_TIMEOUT_MS: int(4000, 500, 60000),
  LLM_SUMMARY_ENABLED: bool(true),
  AI_RATE_LIMIT_PER_MIN: int(10, 1),
  AUTH_RATE_LIMIT_PER_MIN: int(20, 1),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // Treat empty strings (e.g. `DATABASE_URL=` in .env) as unset.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ''));
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const env = parsed.data;

  if (env.NODE_ENV === 'production') {
    if (env.JWT_SECRET === 'dev-only-secret-change-me-please') {
      throw new Error('JWT_SECRET must be set in production');
    }
    if ((!env.DATABASE_URL || !env.REDIS_URL) && !env.ALLOW_MEMORY_DRIVERS) {
      throw new Error('DATABASE_URL and REDIS_URL are required in production (or set ALLOW_MEMORY_DRIVERS=true)');
    }
  }
  if (env.MIN_JOIN_WINDOW_SEC > env.MAX_JOIN_WINDOW_SEC) {
    throw new Error('MIN_JOIN_WINDOW_SEC must be <= MAX_JOIN_WINDOW_SEC');
  }
  return env;
}
