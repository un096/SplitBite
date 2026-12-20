import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import type { Container } from '../container';
import type { AuthUser } from '../services/authService';
import { logger } from '../utils/logger';

/**
 * Socket.IO contract
 *  client -> server
 *    presence:update  { blockId?, lat?, lng? }   heartbeat (every ~60s) + on block change
 *    order:watch      { orderId }                 subscribe to live updates for one order
 *    order:unwatch    { orderId }
 *  server -> client
 *    server:hello          { serverNow, userId }  used for countdown clock-skew correction
 *    group_order:nearby    NearbyOrderPayload     popup: someone near you started an order
 *    group_order:updated   OrderView              someone joined/left; live split
 *    group_order:closed    OrderView              locked / failed / cancelled
 *    group_order:summary   { orderId, summary }   LLM-polished lock message (after grounding check)
 *    group_order:settlement OrderView             someone's payment status changed (PENDING <-> PAID)
 */

const PresenceSchema = z.object({
  blockId: z.string().max(40).nullish(),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
});
const WatchSchema = z.object({ orderId: z.uuid() });

type Ack = (res: Record<string, unknown>) => void;

function safeHandler(socket: Socket, name: string, fn: (payload: unknown, ack?: Ack) => Promise<void>) {
  socket.on(name, (payload: unknown, ack?: unknown) => {
    const reply = typeof ack === 'function' ? (ack as Ack) : undefined;
    fn(payload, reply).catch((err) => {
      logger.warn({ err, event: name }, 'socket handler failed');
      reply?.({ ok: false, error: 'internal_error' });
    });
  });
}

export function attachSockets(io: Server, c: Container): void {
  io.use((socket, next) => {
    const token = (socket.handshake.auth as { token?: string })?.token ?? '';
    c.auth
      .verifyAccess(String(token))
      .then((user) => {
        socket.data.user = user;
        next();
      })
      .catch(() => next(new Error('UNAUTHORIZED')));
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as AuthUser;
    void socket.join(`user:${user.id}`);
    socket.emit('server:hello', { serverNow: Date.now(), userId: user.id });

    safeHandler(socket, 'presence:update', async (payload, ack) => {
      const parsed = PresenceSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: 'invalid_presence' });
      const { blockId = null, lat = null, lng = null } = parsed.data;
      if (blockId && !(await c.views.block(blockId))) return ack?.({ ok: false, error: 'unknown_block' });
      await c.presence.upsert(user.id, { blockId: blockId ?? null, lat: lat ?? null, lng: lng ?? null });
      ack?.({ ok: true, serverNow: Date.now() });
    });

    safeHandler(socket, 'order:watch', async (payload, ack) => {
      const parsed = WatchSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: 'invalid_order_id' });
      await socket.join(`order:${parsed.data.orderId}`);
      ack?.({ ok: true });
    });

    safeHandler(socket, 'order:unwatch', async (payload, ack) => {
      const parsed = WatchSchema.safeParse(payload);
      if (!parsed.success) return ack?.({ ok: false, error: 'invalid_order_id' });
      await socket.leave(`order:${parsed.data.orderId}`);
      ack?.({ ok: true });
    });

    socket.on('disconnect', () => {
      // Only go offline when the user's last tab/device disconnects.
      io.in(`user:${user.id}`)
        .fetchSockets()
        .then((remaining) => (remaining.length === 0 ? c.presence.remove(user.id) : undefined))
        .catch((err) => logger.warn({ err }, 'presence cleanup failed'));
    });
  });

  c.events.on('nearby', ({ userIds, payload }) => {
    io.to(userIds.map((id) => `user:${id}`)).emit('group_order:nearby', payload);
  });
  c.events.on('updated', ({ order }) => {
    io.to(`order:${order.id}`).emit('group_order:updated', order);
  });
  c.events.on('closed', ({ order }) => {
    const rooms = new Set([`order:${order.id}`, ...order.participants.map((p) => `user:${p.userId}`)]);
    for (const d of order.lockReport?.droppedParticipants ?? []) rooms.add(`user:${d.userId}`);
    io.to([...rooms]).emit('group_order:closed', order);
  });
  c.events.on('settlement', ({ order }) => {
    const rooms = new Set([`order:${order.id}`, ...order.participants.map((p) => `user:${p.userId}`)]);
    io.to([...rooms]).emit('group_order:settlement', order);
  });
  c.events.on('summary', (s) => {
    io.to(`order:${s.orderId}`).emit('group_order:summary', s);
  });
}
