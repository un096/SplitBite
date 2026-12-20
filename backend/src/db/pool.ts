import { Pool, type PoolConfig } from 'pg';
import type { Env } from '../config/env';
import { logger } from '../utils/logger';

/**
 * TLS note: node-postgres treats `sslmode=require` in the URL as verify-full, and URL params override the
 * `ssl` option object. Managed providers like Aiven use their own CA, so a copied URL fails with
 * "self-signed certificate in certificate chain". With DATABASE_SSL=true we strip sslmode from the URL and
 * configure TLS here: verified against DATABASE_CA_CERT when given, encrypted-but-unverified otherwise.
 */
export function buildPoolConfig(env: Env): PoolConfig {
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set');
  let connectionString = env.DATABASE_URL;
  let ssl: PoolConfig['ssl'];
  if (env.DATABASE_SSL) {
    const url = new URL(env.DATABASE_URL);
    url.searchParams.delete('sslmode');
    url.searchParams.delete('ssl');
    connectionString = url.toString();
    if (env.DATABASE_CA_CERT) {
      ssl = { ca: env.DATABASE_CA_CERT.replace(/\\n/g, '\n'), rejectUnauthorized: true };
    } else {
      logger.warn('DATABASE_SSL=true without DATABASE_CA_CERT: traffic is encrypted but the server certificate is not verified');
      ssl = { rejectUnauthorized: false };
    }
  }
  return {
    connectionString,
    ssl,
    max: env.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  };
}

export function createPool(env: Env): Pool {
  const pool = new Pool(buildPoolConfig(env));
  pool.on('error', (err) => logger.error({ err }, 'postgres pool error'));
  return pool;
}
