import type {
  AiEvent,
  GroupOrder,
  GroupOrderWithParticipants,
  MenuItem,
  Participant,
  PaymentStatus,
  RefreshTokenRecord,
  Settlement,
  User,
} from '../../types';
import { KeyedMutex } from '../../utils/keyedMutex';
import { SEED_BLOCKS, SEED_MENU, SEED_RESTAURANTS } from '../seedData';
import type {
  AiEventsRepo,
  CatalogRepo,
  DataLayer,
  NewAiEvent,
  NewGroupOrder,
  NewParticipant,
  NewRefreshToken,
  NewUser,
  OrderTx,
  OrdersRepo,
  SavingsStats,
  TokensRepo,
  UsersRepo,
} from '../types';

/**
 * In-memory driver: zero-dependency local dev, tests, and single-instance demos.
 * Same contracts as the Postgres driver, including atomic order transactions.
 */
const clone = <T>(v: T): T => structuredClone(v);

class MemoryUsers implements UsersRepo {
  constructor(private users: Map<string, User>) {}
  async create(u: NewUser): Promise<User> {
    const email = u.email.toLowerCase();
    for (const existing of this.users.values()) {
      if (existing.email === email) throw Object.assign(new Error('duplicate email'), { code: '23505' });
    }
    const user: User = { ...u, email, homeLat: u.homeLat ?? null, homeLng: u.homeLng ?? null, createdAt: new Date() };
    this.users.set(user.id, user);
    return clone(user);
  }
  async findByEmail(email: string) {
    const e = email.toLowerCase();
    for (const u of this.users.values()) if (u.email === e) return clone(u);
    return null;
  }
  async findById(id: string) {
    const u = this.users.get(id);
    return u ? clone(u) : null;
  }
  async updateLocation(id: string, loc: { hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null }) {
    const u = this.users.get(id);
    if (!u) return;
    if (loc.hostelBlockId !== undefined) u.hostelBlockId = loc.hostelBlockId;
    if (loc.homeLat !== undefined) u.homeLat = loc.homeLat;
    if (loc.homeLng !== undefined) u.homeLng = loc.homeLng;
  }
}

class MemoryTokens implements TokensRepo {
  private tokens = new Map<string, RefreshTokenRecord>();
  async insert(t: NewRefreshToken) {
    this.tokens.set(t.id, { ...t, revokedAt: null, revokedReason: null, replacedBy: null, createdAt: new Date() });
  }
  async findByHash(hash: string) {
    for (const t of this.tokens.values()) if (t.tokenHash === hash) return clone(t);
    return null;
  }
  async revoke(id: string, reason: string, replacedBy: string | null = null) {
    const t = this.tokens.get(id);
    if (t && !t.revokedAt) Object.assign(t, { revokedAt: new Date(), revokedReason: reason, replacedBy });
  }
  async revokeFamily(familyId: string, reason: string) {
    let n = 0;
    for (const t of this.tokens.values()) {
      if (t.familyId === familyId && !t.revokedAt) {
        Object.assign(t, { revokedAt: new Date(), revokedReason: reason });
        n += 1;
      }
    }
    return n;
  }
}

class MemoryCatalog implements CatalogRepo {
  async listBlocks() {
    return clone(SEED_BLOCKS);
  }
  async getBlock(id: string) {
    return clone(SEED_BLOCKS.find((b) => b.id === id) ?? null);
  }
  async listRestaurants() {
    return clone(SEED_RESTAURANTS.filter((r) => r.isActive));
  }
  async getRestaurant(id: string) {
    return clone(SEED_RESTAURANTS.find((r) => r.id === id) ?? null);
  }
  async getMenu(restaurantId: string): Promise<MenuItem[]> {
    return clone(SEED_MENU.filter((m) => m.restaurantId === restaurantId && m.isAvailable));
  }
}

class MemoryOrders implements OrdersRepo {
  private orders = new Map<string, GroupOrder>();
  private participants = new Map<string, Participant[]>();
  private settlements = new Map<string, Settlement[]>();
  private mutex = new KeyedMutex();

  /** txDelayMs widens race windows in tests to prove the lock is what keeps writes consistent. */
  constructor(private opts: { txDelayMs?: number; disableLocking?: boolean } = {}) {}

  private hydrate(o: GroupOrder): GroupOrderWithParticipants {
    return clone({ ...o, participants: this.participants.get(o.id) ?? [], settlements: this.settlements.get(o.id) ?? [] });
  }

  async create(order: NewGroupOrder, creator: NewParticipant) {
    const o: GroupOrder = { ...order, status: 'open', lockedAt: null, summary: null, lockReport: null, totalSavingsPaise: 0 };
    this.orders.set(o.id, o);
    this.participants.set(o.id, [{ ...creator, joinedAt: new Date() }]);
    return this.hydrate(o);
  }
  async get(id: string) {
    const o = this.orders.get(id);
    return o ? this.hydrate(o) : null;
  }
  async listOpen() {
    return [...this.orders.values()]
      .filter((o) => o.status === 'open')
      .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime())
      .map((o) => this.hydrate(o));
  }
  async listForUser(userId: string, limit: number) {
    return [...this.orders.values()]
      .filter((o) => (this.participants.get(o.id) ?? []).some((p) => p.userId === userId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((o) => this.hydrate(o));
  }
  async listDueForLock(now: Date) {
    return [...this.orders.values()]
      .filter((o) => o.status === 'open' && o.expiresAt.getTime() <= now.getTime())
      .map((o) => o.id);
  }

  async withOrderLock<T>(orderId: string, fn: (tx: OrderTx) => Promise<T>): Promise<T> {
    const critical = async () => {
      const current = this.orders.get(orderId);
      if (!current) throw Object.assign(new Error('order not found'), { code: 'ORDER_NOT_FOUND' });
      // Copy-on-write: mutations apply to drafts and are committed only if fn resolves.
      const draftOrder = clone(current);
      let draftParts = clone(this.participants.get(orderId) ?? []);
      let draftSettlements = clone(this.settlements.get(orderId) ?? []);
      const tx: OrderTx = {
        get order() {
          return clone(draftOrder);
        },
        get participants() {
          return clone(draftParts);
        },
        async upsertParticipant(p) {
          const existing = draftParts.find((x) => x.userId === p.userId);
          const row: Participant = { ...p, joinedAt: existing?.joinedAt ?? new Date() };
          if (existing) row.id = existing.id;
          draftParts = existing ? draftParts.map((x) => (x.userId === p.userId ? row : x)) : [...draftParts, row];
          return clone(row);
        },
        async removeParticipant(userId) {
          draftParts = draftParts.filter((x) => x.userId !== userId);
        },
        async setStatus(status, patch = {}) {
          draftOrder.status = status;
          if (patch.lockedAt !== undefined) draftOrder.lockedAt = patch.lockedAt;
          if (patch.summary !== undefined) draftOrder.summary = patch.summary;
          if (patch.lockReport !== undefined) draftOrder.lockReport = patch.lockReport;
          if (patch.totalSavingsPaise !== undefined) draftOrder.totalSavingsPaise = patch.totalSavingsPaise;
        },
        async createSettlements(rows) {
          if (draftSettlements.length) throw new Error('settlement already exists for this order');
          draftSettlements = rows.map((r) => ({ ...r, paidAt: r.status === 'PAID' ? new Date() : null, markedBy: r.markedBy ?? null }));
        },
      };
      if (this.opts.txDelayMs) await new Promise((r) => setTimeout(r, this.opts.txDelayMs));
      const result = await fn(tx);
      this.orders.set(orderId, draftOrder);
      this.participants.set(orderId, draftParts);
      this.settlements.set(orderId, draftSettlements);
      return result;
    };
    return this.opts.disableLocking ? critical() : this.mutex.run(orderId, critical);
  }

  async updateSummary(orderId: string, summary: string, summarySource: 'template' | 'llm') {
    const o = this.orders.get(orderId);
    if (!o) return;
    o.summary = summary;
    if (o.lockReport) o.lockReport.summarySource = summarySource;
  }

  async setPaymentStatus(orderId: string, userId: string, status: PaymentStatus, markedBy: string) {
    const row = (this.settlements.get(orderId) ?? []).find((s) => s.userId === userId);
    if (!row) return false;
    row.status = status;
    row.paidAt = status === 'PAID' ? new Date() : null;
    row.markedBy = markedBy;
    return true;
  }

  async blockStats(blockId: string, sinceDays: number) {
    const since = Date.now() - sinceDays * 86_400_000;
    let orders = 0;
    let joiners = 0;
    for (const o of this.orders.values()) {
      if (o.blockId !== blockId || o.status !== 'locked' || o.createdAt.getTime() < since) continue;
      orders += 1;
      joiners += Math.max(0, (this.participants.get(o.id)?.length ?? 1) - 1);
    }
    return { orders, joiners };
  }

  async savingsStats(sinceDays: number): Promise<SavingsStats> {
    const since = Date.now() - sinceDays * 86_400_000;
    const byBlock = new Map<string | null, { lockedOrders: number; totalSavedPaise: number }>();
    let lockedOrders = 0;
    let participants = 0;
    let totalSavedPaise = 0;
    for (const o of this.orders.values()) {
      if (o.status !== 'locked' || o.createdAt.getTime() < since) continue;
      lockedOrders += 1;
      participants += this.participants.get(o.id)?.length ?? 0;
      totalSavedPaise += o.totalSavingsPaise;
      const b = byBlock.get(o.blockId) ?? { lockedOrders: 0, totalSavedPaise: 0 };
      b.lockedOrders += 1;
      b.totalSavedPaise += o.totalSavingsPaise;
      byBlock.set(o.blockId, b);
    }
    return {
      lockedOrders,
      participants,
      totalSavedPaise,
      byBlock: [...byBlock.entries()].map(([blockId, v]) => ({ blockId, ...v })).sort((a, b) => b.totalSavedPaise - a.totalSavedPaise),
    };
  }
}

class MemoryAiEvents implements AiEventsRepo {
  private events: AiEvent[] = [];
  async insert(e: NewAiEvent) {
    const ev: AiEvent = { ...e, createdAt: new Date() };
    this.events.push(ev);
    if (this.events.length > 5000) this.events.splice(0, this.events.length - 5000);
    return clone(ev);
  }
  async recent(limit: number, since?: Date) {
    return clone(
      this.events
        .filter((e) => !since || e.createdAt >= since)
        .slice(-limit)
        .reverse(),
    );
  }
}

export function createMemoryDataLayer(opts: { txDelayMs?: number; disableLocking?: boolean } = {}): DataLayer {
  return {
    kind: 'memory',
    users: new MemoryUsers(new Map()),
    tokens: new MemoryTokens(),
    catalog: new MemoryCatalog(),
    orders: new MemoryOrders(opts),
    aiEvents: new MemoryAiEvents(),
    ping: async () => true,
    close: async () => undefined,
  };
}
