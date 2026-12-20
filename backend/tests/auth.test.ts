import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/app';
import type { Container } from '../src/container';
import { createMemoryDataLayer } from '../src/data/memory/memoryStore';
import { createPgDataLayer } from '../src/data/postgres/pgStore';
import type { DataLayer } from '../src/data/types';
import { runMigrations } from '../src/db/migrate';
import { seedCatalog } from '../src/db/seed';
import { testContainer } from './helpers';

/** Access/refresh token lifecycle, logout and zone/location APIs, on memory and (in CI) real Postgres. */
let pool: Pool | null = null;
const drivers: [string, () => Promise<DataLayer>][] = [['memory', async () => createMemoryDataLayer()]];
if (process.env.TEST_DATABASE_URL) {
  drivers.push([
    'postgres',
    async () => {
      if (!pool) {
        pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 10 });
        await runMigrations(pool);
        await seedCatalog(pool);
      }
      return { ...createPgDataLayer(pool), close: async () => undefined };
    },
  ]);
}
afterAll(async () => {
  await pool?.end();
});

describe.each(drivers)('auth sessions [%s]', (_driver, makeData) => {
  let c: Container;
  let app: ReturnType<typeof createApp>;
  const email = () => `user-${Math.random().toString(36).slice(2, 10)}@test.dev`;

  beforeEach(async () => {
    c = await testContainer({ data: await makeData() });
    app = createApp(c);
  });
  afterEach(async () => {
    await c.close();
  });

  async function register() {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Tester', email: email(), password: 'password123', hostelBlockId: 'block-b' })
      .expect(201);
    return res.body as { accessToken: string; refreshToken: string; user: { id: string } };
  }

  it('register returns a short-lived access token and an opaque refresh token', async () => {
    const s = await register();
    expect(s.accessToken.split('.')).toHaveLength(3);
    expect(s.refreshToken).not.toContain('.');
    await request(app).get('/api/auth/me').set('authorization', `Bearer ${s.accessToken}`).expect(200);
  });

  it('refresh rotates the token; replaying the old one revokes the whole family', async () => {
    const s = await register();
    const r1 = await request(app).post('/api/auth/refresh').send({ refreshToken: s.refreshToken }).expect(200);
    expect(r1.body.refreshToken).not.toBe(s.refreshToken);

    // Attacker replays the original (already rotated) token
    const replay = await request(app).post('/api/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
    expect(replay.body.error.code).toBe('REFRESH_REUSED');

    // ...which also kills the legitimate user's newer token: both must sign in again
    await request(app).post('/api/auth/refresh').send({ refreshToken: r1.body.refreshToken }).expect(401);
  });

  it('logout blacklists the access token and revokes the refresh token', async () => {
    const s = await register();
    await request(app)
      .post('/api/auth/logout')
      .set('authorization', `Bearer ${s.accessToken}`)
      .send({ refreshToken: s.refreshToken })
      .expect(204);
    const me = await request(app).get('/api/auth/me').set('authorization', `Bearer ${s.accessToken}`).expect(401);
    expect(me.body.error.message).toMatch(/signed out/);
    await request(app).post('/api/auth/refresh').send({ refreshToken: s.refreshToken }).expect(401);
  });

  it('rejects a refresh token used as an access token', async () => {
    const s = await register();
    await request(app).get('/api/auth/me').set('authorization', `Bearer ${s.refreshToken}`).expect(401);
  });

  it('users choose a hostel zone and optional coordinates', async () => {
    const s = await register();
    const zones = await request(app).get('/api/zones').expect(200);
    expect(zones.body.zones.map((z: { id: string }) => z.id)).toContain('block-a');

    const res = await request(app)
      .patch('/api/auth/me')
      .set('authorization', `Bearer ${s.accessToken}`)
      .send({ hostelBlockId: 'block-a', homeLat: 17.9841, homeLng: 79.5302 })
      .expect(200);
    expect(res.body.user).toMatchObject({ hostelBlockId: 'block-a', homeLat: 17.9841, homeLng: 79.5302 });

    await request(app)
      .patch('/api/auth/me')
      .set('authorization', `Bearer ${s.accessToken}`)
      .send({ homeLat: 17.9 })
      .expect(400);
    await request(app)
      .patch('/api/auth/me')
      .set('authorization', `Bearer ${s.accessToken}`)
      .send({ hostelBlockId: 'block-zzz' })
      .expect(404);
  });
});

(process.env.TEST_DATABASE_URL ? describe : describe.skip)('settlement immutability (Postgres trigger)', () => {
  it('refuses to change a settled amount even with raw SQL', async () => {
    const p = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 2 });
    try {
      await runMigrations(p);
      await seedCatalog(p);
      const uid = '00000000-0000-4000-8000-0000000000a1';
      const oid = '00000000-0000-4000-8000-0000000000b1';
      await p.query(`INSERT INTO users (id, name, email, password_hash) VALUES ($1, 'T', $2, 'x') ON CONFLICT DO NOTHING`, [uid, `t-${Date.now()}@x.dev`]);
      await p.query(
        `INSERT INTO group_orders (id, restaurant_id, creator_id, block_id, radius_m, status, split_mode, join_window_sec, expires_at)
         VALUES ($1, 'r-dosa-corner', $2, 'block-b', 300, 'locked', 'equal', 180, now()) ON CONFLICT DO NOTHING`,
        [oid, uid],
      );
      await p.query(
        `INSERT INTO settlements (order_id, user_id, payee_id, amount_paise, savings_paise, status) VALUES ($1, $2, $2, 1000, 0, 'PAID')
         ON CONFLICT DO NOTHING`,
        [oid, uid],
      );
      await expect(p.query('UPDATE settlements SET amount_paise = 1 WHERE order_id = $1', [oid])).rejects.toThrow(/immutable/);
      await expect(p.query(`UPDATE settlements SET status = 'PENDING' WHERE order_id = $1`, [oid])).resolves.toBeDefined();
    } finally {
      await p.end();
    }
  });
});
