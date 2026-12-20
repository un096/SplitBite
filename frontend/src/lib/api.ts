import { storage } from './storage';
import type {
  AiMetrics, AppConfig, MenuItem, OrderSummary, OrderView, ParseOrderResult, PaymentStatus, Prediction, Restaurant,
  SavingsStats, Session, SplitMode, User, Zone,
} from './types';

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

const ACCESS_KEY = 'splitbite.access';
const REFRESH_KEY = 'splitbite.refresh';

let accessToken: string | null = storage.get(ACCESS_KEY);
let refreshToken: string | null = storage.get(REFRESH_KEY);
let onSessionEnded: () => void = () => undefined;

export const tokens = {
  get access() {
    return accessToken;
  },
  get refresh() {
    return refreshToken;
  },
  set(session: Pick<Session, 'accessToken' | 'refreshToken'> | null) {
    accessToken = session?.accessToken ?? null;
    refreshToken = session?.refreshToken ?? null;
    storage.set(ACCESS_KEY, accessToken);
    storage.set(REFRESH_KEY, refreshToken);
  },
  onEnded(fn: () => void) {
    onSessionEnded = fn;
  },
};

async function raw<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(auth && accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'NETWORK', "Can't reach the server. Check that the API is running.");
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, err.code ?? 'HTTP_ERROR', err.message ?? `Request failed (${res.status})`, err.details);
  }
  return data as T;
}

/** Seconds until a JWT's exp claim, or -1 if it can't be read. */
function secondsLeft(token: string | null): number {
  if (!token) return -1;
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    return payload.exp ? payload.exp - Date.now() / 1000 : -1;
  } catch {
    return -1;
  }
}

// Another tab rotated the tokens: adopt them so this tab never presents a spent refresh token (which would trip reuse detection).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === ACCESS_KEY || e.key === REFRESH_KEY) {
      accessToken = storage.get(ACCESS_KEY);
      refreshToken = storage.get(REFRESH_KEY);
      if (!refreshToken) onSessionEnded();
    }
  });
}

async function rotate(): Promise<boolean> {
  // Re-read storage inside the lock: if another tab already rotated, use its tokens instead of refreshing again.
  const stored = storage.get(REFRESH_KEY);
  if (stored && stored !== refreshToken && secondsLeft(storage.get(ACCESS_KEY)) > 15) {
    accessToken = storage.get(ACCESS_KEY);
    refreshToken = stored;
    return true;
  }
  if (!refreshToken) return false;
  try {
    tokens.set(await raw<Session>('POST', '/api/auth/refresh', { refreshToken }, false));
    return true;
  } catch (err) {
    // Only a rejected refresh token ends the session; offline, rate limits and 5xx keep it for a later retry.
    if (err instanceof ApiError && err.status === 401) {
      tokens.set(null);
      onSessionEnded();
    }
    return false;
  }
}

/**
 * One refresh at a time: parallel calls in this tab share one promise, and the Web Locks API serialises
 * refreshes across tabs of the same browser.
 */
let refreshing: Promise<boolean> | null = null;

export function refreshSession(): Promise<boolean> {
  if (!refreshToken && !storage.get(REFRESH_KEY)) return Promise.resolve(false);
  if (!refreshing) {
    const run: Promise<boolean> =
      typeof navigator !== 'undefined' && navigator.locks
        ? navigator.locks.request('splitbite-token-refresh', rotate).then((ok) => ok)
        : rotate();
    refreshing = run.finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

/** The current access token, refreshed first if it is about to expire (used by the socket handshake). */
export async function freshAccessToken(): Promise<string | null> {
  if (refreshToken && secondsLeft(accessToken) < 15) await refreshSession();
  return accessToken;
}

/** Authenticated call: refreshes ahead of expiry, and on a 401 refreshes once and retries. */
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (refreshToken && secondsLeft(accessToken) < 15) await refreshSession();
  try {
    return await raw<T>(method, path, body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401 && refreshToken && (await refreshSession())) {
      return raw<T>(method, path, body);
    }
    throw err;
  }
}

export interface ItemReq { menuItemId: string; quantity: number }
export interface CartBody { items: ItemReq[]; tipPaise: number; maxBudgetPaise: number | null; source: 'manual' | 'ai' }

export const api = {
  config: () => raw<AppConfig>('GET', '/api/meta/config', undefined, false),
  zones: () => raw<{ zones: Zone[]; defaultRadiusM: number }>('GET', '/api/zones', undefined, false),
  login: (email: string, password: string) => raw<Session>('POST', '/api/auth/login', { email, password }, false),
  register: (b: { name: string; email: string; password: string; hostelBlockId: string | null; homeLat?: number | null; homeLng?: number | null }) =>
    raw<Session>('POST', '/api/auth/register', b, false),
  logout: () => call<null>('POST', '/api/auth/logout', refreshToken ? { refreshToken } : {}),
  me: () => call<{ user: User }>('GET', '/api/auth/me'),
  updateMe: (b: { hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null }) => call<{ user: User }>('PATCH', '/api/auth/me', b),

  restaurants: () => call<{ restaurants: Restaurant[] }>('GET', '/api/restaurants'),
  restaurant: (id: string) => call<{ restaurant: Restaurant; menu: MenuItem[] }>('GET', `/api/restaurants/${id}`),

  nearby: (blockId?: string) =>
    call<{ orders: OrderView[]; serverNow: number }>('GET', `/api/orders/nearby${blockId ? `?blockId=${encodeURIComponent(blockId)}` : ''}`),
  mine: () => call<{ orders: OrderView[]; serverNow: number }>('GET', '/api/orders/mine'),
  order: (id: string) => call<{ order: OrderView }>('GET', `/api/orders/${id}`),
  createOrder: (b: CartBody & { restaurantId: string; blockId: string | null; joinWindowSec: number; splitMode: SplitMode }) =>
    call<{ order: OrderView & { notifiedCount: number } }>('POST', '/api/orders', b),
  join: (id: string, b: CartBody) => call<{ order: OrderView }>('POST', `/api/orders/${id}/join`, b),
  updateItems: (id: string, b: CartBody) => call<{ order: OrderView }>('PUT', `/api/orders/${id}/items`, b),
  leave: (id: string) => call<{ order: OrderView }>('POST', `/api/orders/${id}/leave`),
  cancel: (id: string) => call<{ order: OrderView }>('POST', `/api/orders/${id}/cancel`),
  lock: (id: string) => call<{ order: OrderView }>('POST', `/api/orders/${id}/lock`),
  setPayment: (id: string, userId: string, status: PaymentStatus) =>
    call<{ order: OrderView }>('PATCH', `/api/orders/${id}/settlements/${userId}`, { status }),

  parseOrder: (text: string, target: { restaurantId?: string; orderId?: string }) =>
    call<{ restaurantId: string; result: ParseOrderResult }>('POST', '/api/ai/parse-order', { text, ...target }),
  predictWindow: (restaurantId: string, blockId: string | null, windowMin?: number) => {
    const q = new URLSearchParams({ restaurantId });
    if (blockId) q.set('blockId', blockId);
    if (windowMin) q.set('windowMin', String(windowMin));
    return call<{ prediction: Prediction }>('GET', `/api/ai/predict-window?${q}`);
  },
  orderSummary: (orderId: string, polish = false) => call<{ summary: OrderSummary }>('POST', '/api/ai/order-summary', { orderId, polish }),
  metrics: () => call<{ metrics: AiMetrics; llm: { enabled: boolean; model: string }; savings: SavingsStats }>('GET', '/api/ai/metrics'),
};
