import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { logger } from '../utils/logger';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../migrations');
const ADVISORY_LOCK_ID = 727_001; // arbitrary, constant across instances

/**
 * Applies *.sql files in order, once each. A Postgres advisory lock makes this safe when
 * several instances boot at the same time (e.g. Render zero-downtime deploys).
 */
export async function runMigrations(pool: Pool): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK_ID]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const done = new Set((await client.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
        logger.info({ file }, 'migration applied');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [ADVISORY_LOCK_ID]).catch(() => undefined);
    client.release();
  }
  return applied;
}

// `npm run migrate`
if (require.main === module) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { loadEnv } = require('../config/env') as typeof import('../config/env');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { createPool } = require('./pool') as typeof import('./pool');
  const pool = createPool(loadEnv());
  runMigrations(pool)
    .then((files) => {
      logger.info({ files }, 'migrations complete');
      return pool.end();
    })
    .catch((err) => {
      logger.error({ err }, 'migration failed');
      process.exit(1);
    });
}
