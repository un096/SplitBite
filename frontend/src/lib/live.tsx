import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import { api, API_URL, freshAccessToken, refreshSession } from './api';
import { useAuth } from './auth';
import { useToasts } from './toast';
import type { NearbyOrderPayload, OrderView } from './types';

type Status = 'connecting' | 'live' | 'offline';

interface LiveState {
  status: Status;
  /** serverNow - Date.now(); countdowns use server time so a wrong phone clock can't skew them */
  serverOffset: number;
  orders: OrderView[];
  popups: NearbyOrderPayload[];
  getOrder(id: string): OrderView | undefined;
  upsert(order: OrderView): void;
  watch(orderId: string): void;
  dismissPopup(orderId: string): void;
  refresh(): Promise<void>;
  aiTick: number;
  bumpAi(): void;
}

const Ctx = createContext<LiveState | null>(null);
const HEARTBEAT_MS = 60_000;

export function LiveProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { push } = useToasts();
  const [status, setStatus] = useState<Status>('connecting');
  const [serverOffset, setServerOffset] = useState(0);
  const [byId, setById] = useState<Record<string, OrderView>>({});
  const [popups, setPopups] = useState<NearbyOrderPayload[]>([]);
  const [aiTick, setAiTick] = useState(0);
  const socketRef = useRef<Socket | null>(null);
  const watched = useRef(new Set<string>());
  const blockId = user?.hostelBlockId ?? null;
  const location = useRef({ blockId, lat: user?.homeLat ?? null, lng: user?.homeLng ?? null });
  location.current = { blockId, lat: user?.homeLat ?? null, lng: user?.homeLng ?? null };

  const syncClock = (serverNow: number) => setServerOffset(serverNow - Date.now());

  const watch = useCallback((orderId: string) => {
    watched.current.add(orderId);
    socketRef.current?.emit('order:watch', { orderId });
  }, []);

  const upsert = useCallback(
    (o: OrderView) => {
      setById((m) => ({ ...m, [o.id]: o }));
      watch(o.id);
    },
    [watch],
  );

  const refresh = useCallback(async () => {
    const [near, mine] = await Promise.all([api.nearby(location.current.blockId ?? undefined), api.mine()]);
    syncClock(near.serverNow);
    setById((prev) => {
      const next: Record<string, OrderView> = {};
      // Keep orders a page is looking at even if they dropped out of the feed (e.g. just locked).
      for (const id of watched.current) if (prev[id]) next[id] = prev[id]!;
      for (const o of [...mine.orders.slice(0, 8), ...near.orders]) next[o.id] = o;
      return next;
    });
    for (const o of near.orders) watch(o.id);
  }, [watch]);

  const sendPresence = useCallback(() => {
    socketRef.current?.emit('presence:update', location.current, (ack: { ok: boolean; serverNow?: number }) => {
      if (ack?.serverNow) syncClock(ack.serverNow);
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    const socket = io(API_URL || undefined, {
      // A function, so every reconnect sends the *current* access token (it rotates every 15 minutes).
      auth: (cb) => void freshAccessToken().then((token) => cb({ token })),
      transports: ['websocket', 'polling'],
      reconnectionDelayMax: 10_000,
    });
    socketRef.current = socket;
    setStatus('connecting');

    socket.on('connect', () => {
      setStatus('live');
      sendPresence();
      for (const id of watched.current) socket.emit('order:watch', { orderId: id });
      // Events emitted while we were away are not replayed: resync from REST on every (re)connect.
      refresh().catch(() => undefined);
    });
    socket.on('disconnect', () => setStatus('offline'));
    socket.on('connect_error', async (err) => {
      setStatus('offline');
      if (err.message === 'UNAUTHORIZED' && (await refreshSession())) socket.connect();
    });
    socket.on('server:hello', (p: { serverNow: number }) => syncClock(p.serverNow));

    socket.on('group_order:nearby', (p: NearbyOrderPayload) => {
      syncClock(p.serverNow);
      upsert(p.order);
      setPopups((list) => [p, ...list.filter((x) => x.order.id !== p.order.id)].slice(0, 3));
    });
    const replace = (o: OrderView) => setById((m) => ({ ...m, [o.id]: o }));
    socket.on('group_order:updated', (o: OrderView) => {
      syncClock(o.serverNow);
      replace(o);
    });
    socket.on('group_order:settlement', replace);
    socket.on('group_order:closed', (o: OrderView) => {
      replace(o);
      setPopups((list) => list.filter((x) => x.order.id !== o.id));
      const mine = o.participants.some((p) => p.userId === user.id);
      const dropped = o.lockReport?.droppedParticipants.find((d) => d.userId === user.id);
      if (dropped) push('error', `You were removed from ${o.restaurant.name}: ${dropped.reason}.`);
      else if (mine && o.status === 'locked') push('success', `${o.restaurant.name} order locked. Your share is ready.`);
      else if (mine && o.status === 'failed') push('error', o.summary ?? 'The group order was not placed.');
      setAiTick((t) => t + 1);
    });
    socket.on('group_order:summary', (s: { orderId: string; summary: string }) => {
      setById((m) => (m[s.orderId] ? { ...m, [s.orderId]: { ...m[s.orderId]!, summary: s.summary } } : m));
      setAiTick((t) => t + 1);
    });

    const heartbeat = setInterval(sendPresence, HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        sendPresence();
        refresh().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(heartbeat);
      document.removeEventListener('visibilitychange', onVisible);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user?.id, push, refresh, sendPresence, upsert]); // eslint-disable-line react-hooks/exhaustive-deps

  // Zone or coordinates changed: tell the server where we are and reload the feed.
  useEffect(() => {
    if (!socketRef.current?.connected) return;
    sendPresence();
    refresh().catch(() => undefined);
  }, [blockId, user?.homeLat, user?.homeLng, sendPresence, refresh]);

  const orders = useMemo(() => Object.values(byId), [byId]);
  const value = useMemo<LiveState>(
    () => ({
      status,
      serverOffset,
      orders,
      popups,
      getOrder: (id) => byId[id],
      upsert,
      watch,
      dismissPopup: (id) => setPopups((list) => list.filter((p) => p.order.id !== id)),
      refresh,
      aiTick,
      bumpAi: () => setAiTick((t) => t + 1),
    }),
    [status, serverOffset, orders, popups, byId, upsert, watch, refresh, aiTick],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLive(): LiveState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLive outside LiveProvider');
  return v;
}
