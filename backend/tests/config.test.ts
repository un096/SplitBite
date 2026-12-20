import { buildOriginMatcher } from '../src/config/cors';
import { loadEnv } from '../src/config/env';
import { buildPoolConfig } from '../src/db/pool';

describe('environment validation', () => {
  it('treats empty strings as unset and applies defaults', () => {
    const env = loadEnv({ DATABASE_URL: '', REDIS_URL: '' });
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.MAX_PARTICIPANTS).toBe(10);
  });

  it('refuses to boot production with the dev JWT secret or without Postgres/Redis', () => {
    expect(() => loadEnv({ NODE_ENV: 'production', DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x' })).toThrow(/JWT_SECRET/);
    expect(() => loadEnv({ NODE_ENV: 'production', JWT_SECRET: 'a-real-secret-value-123' })).toThrow(/DATABASE_URL and REDIS_URL/);
  });

  it('reports every invalid variable at once', () => {
    expect(() => loadEnv({ PORT: 'abc', LLM_BASE_URL: 'not a url' })).toThrow(/PORT.*LLM_BASE_URL/);
  });
});

describe('postgres TLS config', () => {
  it('strips sslmode from the URL so the explicit TLS options win', () => {
    const cfg = buildPoolConfig(loadEnv({ DATABASE_URL: 'postgres://u:p@h.aivencloud.com:12345/db?sslmode=require', DATABASE_SSL: 'true' }));
    expect(cfg.connectionString).not.toContain('sslmode');
    expect(cfg.ssl).toEqual({ rejectUnauthorized: false });
  });

  it('verifies the server certificate when a CA is provided', () => {
    const cfg = buildPoolConfig(loadEnv({ DATABASE_URL: 'postgres://h/db', DATABASE_SSL: 'true', DATABASE_CA_CERT: '-----BEGIN CERTIFICATE-----\\nabc\\n-----END CERTIFICATE-----' }));
    expect(cfg.ssl).toEqual({ ca: '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----', rejectUnauthorized: true });
  });
});

describe('CORS origin matcher', () => {
  const allowed = buildOriginMatcher('https://splitbite.vercel.app, https://splitbite-*.vercel.app');
  it('allows the production site and Vercel preview deploys', () => {
    expect(allowed('https://splitbite.vercel.app')).toBe(true);
    expect(allowed('https://splitbite-git-feat-x.vercel.app')).toBe(true);
  });
  it('rejects look-alike origins', () => {
    expect(allowed('https://evil-splitbite.vercel.app')).toBe(false);
    expect(allowed('https://splitbite.vercel.app.evil.com')).toBe(false);
  });
});
