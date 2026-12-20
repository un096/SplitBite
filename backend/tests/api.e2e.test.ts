import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Redis from 'ioredis';
import { Server } from 'socket.io';
import { io as ioClient, type Socket } from 'socket.io-client';
import request from 'supertest';
import { createApp } from '../src/app';
import type { Container } from '../src/container';
import { RedisPresenceStore } from '../src/services/geo/presence';
import { attachSockets } from '../src/sockets';
import { FakeLlm, testContainer } from './helpers';

/**
 * End-to-end: REST + Socket.IO on a real HTTP server.
 * Uses Redis for presence when TEST_REDIS_URL is set (CI), otherwise the in-memory store.
 */
describe('group order flow over REST + Socket.IO', () => {
  let c: Container;
  let server: http.Server;
  let io: Server;
  let url: string;
  let redis: Redis | null = null;
  const sockets: Socket[] = [];

  const llm = new FakeLlm([
    {
      content: JSON.stringify({
        items: [{ name: 'Butter Naan', menu_item_id: 'm-butter-naan', quantity: 2 }],
        max_budget: 200,
        dietary_tags: ['veg'],
        notes: null,
      }),
    },
    { content: JSON.stringify({ message: 'Order locked: 2 students, ₹41.30 each in fees!' }) },
  ]);

  beforeAll(async () => {
    if (process.env.TEST_REDIS_URL) {
      redis = new Redis(process.env.TEST_REDIS_URL);
      await redis.flushdb();
    }
    c = await testContainer({ llm, ...(redis ? { presence: new RedisPresenceStore(redis, 120) } : {}) });
    server = http.createServer(createApp(c));
    io = new Server(server);
    attachSockets(io, c);
    await new Promise<void>((r) => server.listen(0, r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    sockets.forEach((s) => s.disconnect());
    io.close();
    await c.close();
    await redis?.quit();
  });

  async function register(name: string, block = 'block-b') {
    const res = await request(url)
      .post('/api/auth/register')
      .send({ name, email: `${name.toLowerCase()}@e2e.dev`, password: 'password123', hostelBlockId: block })
      .expect(201);
    return { token: res.body.accessToken as string, refreshToken: res.body.refreshToken as string, user: res.body.user as { id: string } };
  }

  function connect(token: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = ioClient(url, { auth: { token }, transports: ['websocket'], reconnection: false });
      sockets.push(s);
      s.on('connect', () => resolve(s));
      s.on('connect_error', reject);
    });
  }

  const once = <T>(s: Socket, event: string, ms = 3000) =>
    new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), ms);
      s.once(event, (data: T) => {
        clearTimeout(t);
        resolve(data);
      });
    });

  it('serves /health with dependency checks', async () => {
    const res = await request(url).get('/health').expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.checks.llm.enabled).toBe(true);
  });

  it('rejects unauthenticated sockets and API calls', async () => {
    await request(url).get('/api/orders/nearby').expect(401);
    await expect(connect('not-a-token')).rejects.toThrow(/UNAUTHORIZED/);
  });

  it('validates request bodies with field-level errors', async () => {
    const res = await request(url).post('/api/auth/register').send({ name: 'x', email: 'nope', password: '1' }).expect(400);
    expect(res.body.error.details.map((d: { path: string }) => d.path).sort()).toEqual(['email', 'name', 'password']);
  });

  it('popup -> AI parse -> join -> live split -> lock -> summary', async () => {
    const aarav = await register('Aarav');
    const diya = await register('Diya');
    const meera = await register('Meera', 'pg-block'); // far away: must NOT get the popup

    const aSock = await connect(aarav.token);
    const dSock = await connect(diya.token);
    const mSock = await connect(meera.token);
    for (const [s, blockId] of [[aSock, 'block-b'], [dSock, 'block-b'], [mSock, 'pg-block']] as const) {
      const ack = await s.emitWithAck('presence:update', { blockId });
      expect(ack.ok).toBe(true);
    }
    let meeraGotPopup = false;
    mSock.on('group_order:nearby', () => (meeraGotPopup = true));

    // 1. Aarav starts an order; Diya (same block) gets the live popup
    const popup = once<{ order: { id: string }; perPersonNowPaise: number; perPersonIfJoinPaise: number }>(dSock, 'group_order:nearby');
    const created = await request(url)
      .post('/api/orders')
      .set('authorization', `Bearer ${aarav.token}`)
      .send({ restaurantId: 'r-punjabi-dhaba', blockId: 'block-b', joinWindowSec: 300, items: [{ menuItemId: 'm-paneer-butter-masala', quantity: 1 }, { menuItemId: 'm-dal-makhani', quantity: 1 }] })
      .expect(201);
    const orderId = created.body.order.id as string;
    const nearby = await popup;
    expect(nearby.order.id).toBe(orderId);
    expect(nearby.perPersonNowPaise).toBe(8260);
    expect(nearby.perPersonIfJoinPaise).toBe(4130);

    await aSock.emitWithAck('order:watch', { orderId });
    await dSock.emitWithAck('order:watch', { orderId });

    // 2. Diya types her order in plain English
    const parsed = await request(url)
      .post('/api/ai/parse-order')
      .set('authorization', `Bearer ${diya.token}`)
      .send({ text: '2 butter naans, veg, under 200', orderId })
      .expect(200);
    expect(parsed.body.result.status).toBe('ok');

    // 3. She joins with the parsed items; Aarav sees the live split update
    const updated = once<{ participantCount: number; split: { shares: { sharedFeesTotalPaise: number }[] } }>(aSock, 'group_order:updated');
    await request(url)
      .post(`/api/orders/${orderId}/join`)
      .set('authorization', `Bearer ${diya.token}`)
      .send({
        items: parsed.body.result.items.map((i: { menu_item_id: string; qty: number }) => ({ menuItemId: i.menu_item_id, quantity: i.qty })),
        maxBudgetPaise: parsed.body.result.max_budget,
        source: 'ai',
      })
      .expect(200);
    const live = await updated;
    expect(live.participantCount).toBe(2);
    expect(live.split.shares.map((s) => s.sharedFeesTotalPaise)).toEqual([4130, 4130]);

    // 4. Aarav locks early; both get the closed event with the final split, then an LLM summary
    const closed = once<{ status: string; summary: string }>(dSock, 'group_order:closed');
    const summary = once<{ summary: string; source: string }>(dSock, 'group_order:summary');
    await request(url).post(`/api/orders/${orderId}/lock`).set('authorization', `Bearer ${aarav.token}`).expect(200);
    const final = await closed;
    expect(final.status).toBe('locked');
    expect(final.summary).toMatch(/split 2 ways/);
    expect((await summary).source).toBe('llm');

    // 4b. Immutable settlement: Diya owes Aarav her exact share; only payment status can change
    const settled = await request(url).get(`/api/orders/${orderId}`).set('authorization', `Bearer ${diya.token}`).expect(200);
    const rows = settled.body.order.settlement.rows as { userId: string; amountPaise: number; status: string; isPayee: boolean }[];
    const diyaRow = rows.find((r) => r.userId === diya.user.id)!;
    expect(diyaRow).toMatchObject({ status: 'PENDING', isPayee: false });
    expect(diyaRow.amountPaise).toBe(settled.body.order.split.shares.find((sh: { userId: string }) => sh.userId === diya.user.id).totalPaise);
    expect(rows.find((r) => r.userId === aarav.user.id)!.status).toBe('PAID');

    const paidEvent = once<{ settlement: { collectedPaise: number } }>(aSock, 'group_order:settlement');
    await request(url)
      .patch(`/api/orders/${orderId}/settlements/${diya.user.id}`)
      .set('authorization', `Bearer ${aarav.token}`)
      .send({ status: 'PAID' })
      .expect(200);
    expect((await paidEvent).settlement.collectedPaise).toBe(diyaRow.amountPaise);
    // A third person cannot mark someone else's share
    await request(url)
      .patch(`/api/orders/${orderId}/settlements/${diya.user.id}`)
      .set('authorization', `Bearer ${meera.token}`)
      .send({ status: 'PENDING' })
      .expect(403);

    // 4c. Order summary: the deterministic guardrail checklist
    const sum = await request(url).post('/api/ai/order-summary').set('authorization', `Bearer ${aarav.token}`).send({ orderId }).expect(200);
    expect(sum.body.summary.preview).toBe(false);
    expect(sum.body.summary.checks.map((c: { name: string; passed: boolean }) => [c.name, c.passed])).toEqual([
      ['minimum_order', true],
      ['budgets', true],
      ['duplicates', true],
      ['quantities', true],
      ['group_size', true],
    ]);

    // 5. Joining a locked order is a clean 409
    const late = await request(url)
      .post(`/api/orders/${orderId}/join`)
      .set('authorization', `Bearer ${meera.token}`)
      .send({ items: [{ menuItemId: 'm-lassi', quantity: 1 }] })
      .expect(409);
    expect(late.body.error.code).toBe('ORDER_NOT_OPEN');
    expect(meeraGotPopup).toBe(false);

    // 6. Observability recorded both AI calls
    const metrics = await request(url).get('/api/ai/metrics').set('authorization', `Bearer ${aarav.token}`).expect(200);
    const features = metrics.body.metrics.features.map((f: { feature: string }) => f.feature).sort();
    expect(features).toEqual(['lock_summary', 'parse_order']);
    expect(metrics.body.savings.lockedOrders).toBe(1);
    expect(metrics.body.savings.totalSavedPaise).toBe(
      settled.body.order.split.shares.reduce((a: number, sh: { savingsPaise: number }) => a + sh.savingsPaise, 0),
    );
  });

  it('rate-limits the LLM endpoint per user', async () => {
    const u = await register('Spammer');
    const restaurantId = 'r-dosa-corner';
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await request(url).post('/api/ai/parse-order').set('authorization', `Bearer ${u.token}`).send({ text: '1 masala dosa', restaurantId });
      codes.push(res.status);
    }
    expect(codes.filter((s) => s === 429)).toHaveLength(2);
  });
});
