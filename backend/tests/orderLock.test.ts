import { Pool } from 'pg';
import type { Container } from '../src/container';
import { createMemoryDataLayer } from '../src/data/memory/memoryStore';
import { createPgDataLayer } from '../src/data/postgres/pgStore';
import type { DataLayer } from '../src/data/types';
import { runMigrations } from '../src/db/migrate';
import { seedCatalog } from '../src/db/seed';
import Redis from 'ioredis';
import { ExpiryScheduler } from '../src/services/orders/expiryScheduler';
import { MemoryOrderTimers, RedisOrderTimers, type OrderTimerStore } from '../src/services/orders/orderTimers';
import type { User } from '../src/types';
import { makeUser, settle, testContainer } from './helpers';

/**
 * Race-condition suite. Runs against the in-memory driver (with an artificial delay inside every
 * transaction to widen race windows) and, when TEST_DATABASE_URL is set (CI), against real Postgres.
 */
let pool: Pool | null = null;
const drivers: [string, () => Promise<DataLayer>][] = [['memory', async () => createMemoryDataLayer({ txDelayMs: 3 })]];
if (process.env.TEST_DATABASE_URL) {
  drivers.push([
    'postgres',
    async () => {
      if (!pool) {
        pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, max: 20 });
        await runMigrations(pool);
        await seedCatalog(pool);
      }
      const data = createPgDataLayer(pool);
      return { ...data, close: async () => undefined }; // pool closed once in afterAll
    },
  ]);
}
afterAll(async () => {
  await pool?.end();
});

const NAAN = { menuItemId: 'm-butter-naan', quantity: 1 };
const BIG_ORDER = [
  { menuItemId: 'm-butter-naan', quantity: 2 },
  { menuItemId: 'm-paneer-butter-masala', quantity: 1 },
]; // ₹310, above the dhaba's ₹250 minimum

describe.each(drivers)('group order concurrency [%s]', (_driver, makeData) => {
  let c: Container;
  let clock: Date;
  let creator: User;

  const actor = (u: User) => ({ id: u.id, name: u.name });
  const create = (items = BIG_ORDER, windowSec = 120) =>
    c.orders.create(actor(creator), { restaurantId: 'r-punjabi-dhaba', blockId: 'block-b', joinWindowSec: windowSec, splitMode: 'equal', items });
  const users = (n: number, prefix: string) => Promise.all(Array.from({ length: n }, (_, i) => makeUser(c.data, `${prefix}${i}`)));

  beforeEach(async () => {
    clock = new Date();
    c = await testContainer({ data: await makeData(), now: () => clock }, { MAX_PARTICIPANTS: '10' });
    creator = await makeUser(c.data, 'Creator');
  });
  afterEach(async () => {
    await c.close();
  });

  it('locks exactly once when five lockers race (idempotent coordinator)', async () => {
    const order = await create();
    const closed = jest.fn();
    c.events.on('closed', closed);
    const results = await Promise.all(Array.from({ length: 5 }, () => c.coordinator.lock(order.id, 'creator')));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(closed).toHaveBeenCalledTimes(1);
    expect((await c.data.orders.get(order.id))!.status).toBe('locked');
  });

  it('joins racing the lock are either in the final split or rejected, never lost', async () => {
    const order = await create();
    const joiners = await users(8, 'J');
    const joins = joiners.map((j) => c.orders.join(actor(j), order.id, { items: [NAAN] }));
    const all = [...joins.slice(0, 4), c.coordinator.lock(order.id, 'creator'), ...joins.slice(4)];
    const { errors } = await settle(all);
    const joinResults = await Promise.allSettled(joins);
    const succeeded = joiners.filter((_, i) => joinResults[i]!.status === 'fulfilled').map((j) => j.id);

    const final = (await c.data.orders.get(order.id))!;
    expect(final.status).toBe('locked');
    expect(new Set(final.participants.map((p) => p.userId))).toEqual(new Set([creator.id, ...succeeded]));
    expect(new Set(final.lockReport!.split!.shares.map((s) => s.userId))).toEqual(new Set([creator.id, ...succeeded]));
    expect(errors.every((e) => e === 'ORDER_NOT_OPEN')).toBe(true);
    const split = final.lockReport!.split!;
    expect(split.shares.reduce((a, s) => a + s.sharedFeesTotalPaise, 0)).toBe(split.sharedFeesTotalPaise);
    // Settlement is written in the same transaction: one immutable row per final participant
    expect(new Set(final.settlements.map((r) => r.userId))).toEqual(new Set([creator.id, ...succeeded]));
    expect(final.settlements.reduce((a, r) => a + r.amountPaise, 0)).toBe(split.grandTotalPaise);
    expect(final.totalSavingsPaise).toBe(split.shares.reduce((a, s) => a + s.savingsPaise, 0));
  });

  it('never exceeds MAX_PARTICIPANTS under concurrent joins', async () => {
    await c.close();
    c = await testContainer({ data: await makeData(), now: () => clock }, { MAX_PARTICIPANTS: '4' });
    creator = await makeUser(c.data, 'Creator');
    const order = await create();
    const joiners = await users(10, 'F');
    const { ok, errors } = await settle(joiners.map((j) => c.orders.join(actor(j), order.id, { items: [NAAN] })));
    expect(ok).toHaveLength(3);
    expect(errors).toEqual(Array(7).fill('ORDER_FULL'));
    expect((await c.data.orders.get(order.id))!.participants).toHaveLength(4);
  });

  it('re-joining updates your items instead of adding a duplicate participant', async () => {
    const order = await create();
    const [j] = await users(1, 'R');
    await Promise.all([
      c.orders.join(actor(j!), order.id, { items: [NAAN] }),
      c.orders.join(actor(j!), order.id, { items: [{ menuItemId: 'm-lassi', quantity: 2 }] }),
    ]);
    const final = (await c.data.orders.get(order.id))!;
    expect(final.participants.filter((p) => p.userId === j!.id)).toHaveLength(1);
  });

  it('rejects joins after the window closes and the timer lock is a no-op before expiry', async () => {
    const order = await create(BIG_ORDER, 60);
    expect(await c.coordinator.lock(order.id, 'timer')).toBeNull();
    expect((await c.data.orders.get(order.id))!.status).toBe('open');

    clock = new Date(clock.getTime() + 61_000);
    const [late] = await users(1, 'L');
    await expect(c.orders.join(actor(late!), order.id, { items: [NAAN] })).rejects.toMatchObject({ code: 'JOIN_WINDOW_CLOSED' });
    const locked = await c.coordinator.lock(order.id, 'timer');
    expect(locked!.status).toBe('locked');
    expect(await c.coordinator.lock(order.id, 'timer')).toBeNull();
  });

  it('drops a participant whose budget breaks after someone leaves, then re-splits', async () => {
    const order = await create();
    const [b, cUser] = await users(2, 'B');
    await c.orders.join(actor(cUser!), order.id, { items: [NAAN] });
    // 3 people: B pays 45 + 2.25 GST + ~27.54 shared = ₹74.79, inside an ₹80 budget
    await c.orders.join(actor(b!), order.id, { items: [NAAN], maxBudgetPaise: 8000 });
    await c.orders.leave(actor(cUser!), order.id); // now 2 people: B would pay ₹88.55
    const locked = await c.coordinator.lock(order.id, 'creator');
    expect(locked!.status).toBe('locked');
    expect(locked!.participants.map((p) => p.userId)).toEqual([creator.id]);
    expect(locked!.lockReport!.droppedParticipants.map((d) => d.userId)).toEqual([b!.id]);
    expect(locked!.lockReport!.flags.map((f) => f.code)).toEqual(expect.arrayContaining(['BUDGET_EXCEEDED', 'SOLO_ORDER']));
  });

  it('rejects a join that would exceed the joiner’s own budget', async () => {
    const order = await create();
    const [b] = await users(1, 'Tight');
    await expect(c.orders.join(actor(b!), order.id, { items: [NAAN], maxBudgetPaise: 5000 })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
  });

  it('fails the order when the restaurant minimum is not met', async () => {
    const order = await create([NAAN]);
    const res = await c.coordinator.lock(order.id, 'creator');
    expect(res!.status).toBe('failed');
    expect(res!.lockReport!.reason).toBe('Minimum order value not met');
  });
});

describe('why the lock matters', () => {
  it('without the per-order lock, concurrent joins overwrite each other (lost updates)', async () => {
    const c = await testContainer({ data: createMemoryDataLayer({ txDelayMs: 5, disableLocking: true }) });
    const creator = await makeUser(c.data, 'Creator');
    const order = await c.orders.create(
      { id: creator.id, name: creator.name },
      { restaurantId: 'r-punjabi-dhaba', blockId: 'block-b', joinWindowSec: 120, splitMode: 'equal', items: BIG_ORDER },
    );
    const joiners = await Promise.all(Array.from({ length: 5 }, (_, i) => makeUser(c.data, `X${i}`)));
    await Promise.all(joiners.map((j) => c.orders.join({ id: j.id, name: j.name }, order.id, { items: [NAAN] })));
    expect((await c.data.orders.get(order.id))!.participants.length).toBeLessThan(6);
    await c.close();
  });
});

describe('ExpiryScheduler + countdown queue', () => {
  const build = (lock: jest.Mock, timers: OrderTimerStore = new MemoryOrderTimers(), listDueFromDb = async () => [] as string[]) =>
    new ExpiryScheduler({ timers, listDueFromDb, lock, queuePollMs: 60_000, dbSweepMs: 60_000 });

  it('fires the per-order timer once at expiry and clears the countdown', async () => {
    const timers = new MemoryOrderTimers();
    const lock = jest.fn().mockResolvedValue(null);
    const s = build(lock, timers);
    await s.schedule('o1', new Date(Date.now() + 40));
    expect(await timers.remainingMs('o1')).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 150));
    expect(lock).toHaveBeenCalledTimes(1);
    expect(await timers.remainingMs('o1')).toBeNull();
    s.stop();
  });

  it('the countdown queue picks up orders whose in-process timer was lost (restart) and dedupes in-flight locks', async () => {
    const timers = new MemoryOrderTimers();
    await timers.arm('o2', new Date(Date.now() - 1)); // armed by an instance that has since restarted
    let release!: () => void;
    const lock = jest.fn(() => new Promise<void>((r) => (release = r)));
    const s = build(lock as unknown as jest.Mock, timers);
    const first = s.pollQueue();
    await new Promise((r) => setTimeout(r, 10));
    const second = s.pollQueue(); // o2 still being locked: must not double-fire
    await new Promise((r) => setTimeout(r, 10));
    release();
    await Promise.all([first, second]);
    expect(lock).toHaveBeenCalledTimes(1);
    expect(await timers.due(new Date())).toEqual([]);
    s.stop();
  });

  it('the Postgres sweep catches orders that never reached the queue', async () => {
    const lock = jest.fn().mockResolvedValue(null);
    const s = build(lock, new MemoryOrderTimers(), async () => ['o3']);
    await s.sweepDb();
    expect(lock).toHaveBeenCalledWith('o3');
    s.stop();
  });

  (process.env.TEST_REDIS_URL ? it : it.skip)('Redis countdown queue: ZSET due list + PTTL countdown', async () => {
    const redis = new Redis(process.env.TEST_REDIS_URL!);
    try {
      const timers = new RedisOrderTimers(redis);
      const id = `test-${Date.now()}`;
      await timers.arm(id, new Date(Date.now() + 5_000));
      const left = await timers.remainingMs(id);
      expect(left).toBeGreaterThan(3_000);
      expect(left).toBeLessThanOrEqual(5_000);
      expect(await timers.due(new Date())).not.toContain(id);
      expect(await timers.due(new Date(Date.now() + 6_000))).toContain(id);
      await timers.disarm(id);
      expect(await timers.remainingMs(id)).toBeNull();
    } finally {
      await redis.quit();
    }
  });
});
