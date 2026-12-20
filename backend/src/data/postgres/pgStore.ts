import type { Pool, PoolClient } from 'pg';
import type {
  AiEvent,
  GroupOrder,
  GroupOrderWithParticipants,
  HostelBlock,
  MenuItem,
  Participant,
  PaymentStatus,
  RefreshTokenRecord,
  Restaurant,
  Settlement,
  User,
} from '../../types';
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

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Queryable = Pick<Pool, 'query'> | PoolClient;

const mapUser = (r: Row): User => ({
  id: r.id, name: r.name, email: r.email, passwordHash: r.password_hash,
  hostelBlockId: r.hostel_block_id, homeLat: r.home_lat, homeLng: r.home_lng, createdAt: r.created_at,
});
const mapToken = (r: Row): RefreshTokenRecord => ({
  id: r.id, userId: r.user_id, tokenHash: r.token_hash, familyId: r.family_id, expiresAt: r.expires_at,
  revokedAt: r.revoked_at, revokedReason: r.revoked_reason, replacedBy: r.replaced_by, userAgent: r.user_agent,
  createdAt: r.created_at,
});
const mapSettlement = (r: Row): Settlement => ({
  orderId: r.order_id, userId: r.user_id, userName: r.user_name ?? 'Student', payeeId: r.payee_id,
  amountPaise: r.amount_paise, savingsPaise: r.savings_paise, status: r.status, paidAt: r.paid_at, markedBy: r.marked_by,
});
const mapBlock = (r: Row): HostelBlock => ({ id: r.id, name: r.name, campus: r.campus, lat: r.lat, lng: r.lng });
const mapRestaurant = (r: Row): Restaurant => ({
  id: r.id, name: r.name, cuisine: r.cuisine, deliveryFeePaise: r.delivery_fee_paise,
  platformFeePaise: r.platform_fee_paise, minOrderPaise: r.min_order_paise, lat: r.lat, lng: r.lng,
  popularity: Number(r.popularity), avgPrepMin: r.avg_prep_min, isActive: r.is_active,
});
const mapMenu = (r: Row): MenuItem => ({
  id: r.id, restaurantId: r.restaurant_id, name: r.name, pricePaise: r.price_paise,
  isVeg: r.is_veg, tags: r.tags ?? [], prepTimeMin: r.prep_time_min ?? 15, isAvailable: r.is_available,
});
const mapOrder = (r: Row): GroupOrder => ({
  id: r.id, restaurantId: r.restaurant_id, creatorId: r.creator_id, blockId: r.block_id,
  lat: r.lat, lng: r.lng, radiusM: r.radius_m, status: r.status, splitMode: r.split_mode,
  joinWindowSec: r.join_window_sec, expiresAt: r.expires_at, createdAt: r.created_at,
  lockedAt: r.locked_at, summary: r.summary, lockReport: r.lock_report,
  totalSavingsPaise: Number(r.total_savings_paise ?? 0),
});
const mapParticipant = (r: Row): Participant => ({
  id: r.id, orderId: r.order_id, userId: r.user_id, userName: r.user_name ?? 'Student',
  items: r.items, itemsSubtotalPaise: r.items_subtotal_paise, tipPaise: r.tip_paise,
  maxBudgetPaise: r.max_budget_paise, source: r.source, joinedAt: r.joined_at,
});
const mapAiEvent = (r: Row): AiEvent => ({
  id: r.id, createdAt: r.created_at, feature: r.feature, model: r.model, latencyMs: r.latency_ms,
  promptTokens: r.prompt_tokens, completionTokens: r.completion_tokens, schemaValid: r.schema_valid,
  fallbackTriggered: r.fallback_triggered, errorReason: r.error_reason, userId: r.user_id,
});

const PARTICIPANTS_SQL = `
  SELECT p.*, u.name AS user_name FROM order_participants p JOIN users u ON u.id = p.user_id
  WHERE p.order_id = ANY($1::uuid[]) ORDER BY p.joined_at, p.id`;

async function loadParticipants(db: Queryable, orderIds: string[]): Promise<Map<string, Participant[]>> {
  const byOrder = new Map<string, Participant[]>();
  if (orderIds.length === 0) return byOrder;
  const { rows } = await db.query(PARTICIPANTS_SQL, [orderIds]);
  for (const row of rows) {
    const p = mapParticipant(row);
    byOrder.set(p.orderId, [...(byOrder.get(p.orderId) ?? []), p]);
  }
  return byOrder;
}

const SETTLEMENTS_SQL = `
  SELECT s.*, u.name AS user_name FROM settlements s JOIN users u ON u.id = s.user_id
  WHERE s.order_id = ANY($1::uuid[]) ORDER BY (s.user_id = s.payee_id) DESC, u.name`;

async function loadSettlements(db: Queryable, orderIds: string[]): Promise<Map<string, Settlement[]>> {
  const byOrder = new Map<string, Settlement[]>();
  if (orderIds.length === 0) return byOrder;
  const { rows } = await db.query(SETTLEMENTS_SQL, [orderIds]);
  for (const row of rows) {
    const s = mapSettlement(row);
    byOrder.set(s.orderId, [...(byOrder.get(s.orderId) ?? []), s]);
  }
  return byOrder;
}

async function hydrate(db: Queryable, rows: Row[]): Promise<GroupOrderWithParticipants[]> {
  const orders = rows.map(mapOrder);
  const ids = orders.map((o) => o.id);
  const [parts, settlements] = await Promise.all([loadParticipants(db, ids), loadSettlements(db, ids)]);
  return orders.map((o) => ({ ...o, participants: parts.get(o.id) ?? [], settlements: settlements.get(o.id) ?? [] }));
}

const UPSERT_PARTICIPANT_SQL = `
  INSERT INTO order_participants (id, order_id, user_id, items, items_subtotal_paise, tip_paise, max_budget_paise, source)
  VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)
  ON CONFLICT (order_id, user_id) DO UPDATE SET items = EXCLUDED.items,
    items_subtotal_paise = EXCLUDED.items_subtotal_paise, tip_paise = EXCLUDED.tip_paise,
    max_budget_paise = EXCLUDED.max_budget_paise, source = EXCLUDED.source
  RETURNING *`;

const participantParams = (p: NewParticipant) => [
  p.id, p.orderId, p.userId, JSON.stringify(p.items), p.itemsSubtotalPaise, p.tipPaise, p.maxBudgetPaise, p.source,
];

class PgUsers implements UsersRepo {
  constructor(private db: Pool) {}
  async create(u: NewUser) {
    const { rows } = await this.db.query(
      `INSERT INTO users(id, name, email, password_hash, hostel_block_id, home_lat, home_lng) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [u.id, u.name, u.email.toLowerCase(), u.passwordHash, u.hostelBlockId, u.homeLat ?? null, u.homeLng ?? null],
    );
    return mapUser(rows[0]!);
  }
  async findByEmail(email: string) {
    const { rows } = await this.db.query('SELECT * FROM users WHERE email = $1', [email.toLowerCase()]);
    return rows[0] ? mapUser(rows[0]) : null;
  }
  async findById(id: string) {
    const { rows } = await this.db.query('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? mapUser(rows[0]) : null;
  }
  async updateLocation(id: string, loc: { hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null }) {
    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, v: unknown) => {
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    };
    if (loc.hostelBlockId !== undefined) add('hostel_block_id', loc.hostelBlockId);
    if (loc.homeLat !== undefined) add('home_lat', loc.homeLat);
    if (loc.homeLng !== undefined) add('home_lng', loc.homeLng);
    if (sets.length) await this.db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, params);
  }
}

class PgTokens implements TokensRepo {
  constructor(private db: Pool) {}
  async insert(t: NewRefreshToken) {
    await this.db.query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, family_id, expires_at, user_agent) VALUES ($1,$2,$3,$4,$5,$6)`,
      [t.id, t.userId, t.tokenHash, t.familyId, t.expiresAt, t.userAgent],
    );
  }
  async findByHash(hash: string) {
    const { rows } = await this.db.query('SELECT * FROM refresh_tokens WHERE token_hash = $1', [hash]);
    return rows[0] ? mapToken(rows[0]) : null;
  }
  async revoke(id: string, reason: string, replacedBy: string | null = null) {
    await this.db.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = $2, replaced_by = $3 WHERE id = $1 AND revoked_at IS NULL`,
      [id, reason, replacedBy],
    );
  }
  async revokeFamily(familyId: string, reason: string) {
    const res = await this.db.query(
      `UPDATE refresh_tokens SET revoked_at = now(), revoked_reason = $2 WHERE family_id = $1 AND revoked_at IS NULL`,
      [familyId, reason],
    );
    return res.rowCount ?? 0;
  }
}

class PgCatalog implements CatalogRepo {
  constructor(private db: Pool) {}
  async listBlocks() {
    return (await this.db.query('SELECT * FROM hostel_blocks ORDER BY name')).rows.map(mapBlock);
  }
  async getBlock(id: string) {
    const { rows } = await this.db.query('SELECT * FROM hostel_blocks WHERE id = $1', [id]);
    return rows[0] ? mapBlock(rows[0]) : null;
  }
  async listRestaurants() {
    return (await this.db.query('SELECT * FROM restaurants WHERE is_active ORDER BY popularity DESC')).rows.map(mapRestaurant);
  }
  async getRestaurant(id: string) {
    const { rows } = await this.db.query('SELECT * FROM restaurants WHERE id = $1', [id]);
    return rows[0] ? mapRestaurant(rows[0]) : null;
  }
  async getMenu(restaurantId: string) {
    const { rows } = await this.db.query(
      'SELECT * FROM menu_items WHERE restaurant_id = $1 AND is_available ORDER BY name',
      [restaurantId],
    );
    return rows.map(mapMenu);
  }
}

class PgOrders implements OrdersRepo {
  constructor(private pool: Pool) {}

  async create(o: NewGroupOrder, creator: NewParticipant) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO group_orders (id, restaurant_id, creator_id, block_id, lat, lng, radius_m, status, split_mode, join_window_sec, expires_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'open',$8,$9,$10,$11)`,
        [o.id, o.restaurantId, o.creatorId, o.blockId, o.lat, o.lng, o.radiusM, o.splitMode, o.joinWindowSec, o.expiresAt, o.createdAt],
      );
      await client.query(UPSERT_PARTICIPANT_SQL, participantParams(creator));
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    return (await this.get(o.id))!;
  }

  async get(id: string) {
    const { rows } = await this.pool.query('SELECT * FROM group_orders WHERE id = $1', [id]);
    return rows[0] ? (await hydrate(this.pool, rows))[0]! : null;
  }

  async listOpen() {
    const { rows } = await this.pool.query(`SELECT * FROM group_orders WHERE status = 'open' ORDER BY expires_at LIMIT 200`);
    return hydrate(this.pool, rows);
  }

  async listForUser(userId: string, limit: number) {
    const { rows } = await this.pool.query(
      `SELECT o.* FROM group_orders o JOIN order_participants p ON p.order_id = o.id
       WHERE p.user_id = $1 ORDER BY o.created_at DESC LIMIT $2`,
      [userId, limit],
    );
    return hydrate(this.pool, rows);
  }

  async listDueForLock(now: Date) {
    const { rows } = await this.pool.query(
      `SELECT id FROM group_orders WHERE status = 'open' AND expires_at <= $1 ORDER BY expires_at LIMIT 100`,
      [now],
    );
    return rows.map((r) => r.id as string);
  }

  async withOrderLock<T>(orderId: string, fn: (tx: OrderTx) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // Row lock: concurrent joins / lockers for this order queue here until COMMIT.
      const { rows } = await client.query('SELECT * FROM group_orders WHERE id = $1 FOR UPDATE', [orderId]);
      if (!rows[0]) throw Object.assign(new Error('order not found'), { code: 'ORDER_NOT_FOUND' });
      let order = mapOrder(rows[0]);
      let parts = (await loadParticipants(client, [orderId])).get(orderId) ?? [];
      const hasSettlement = ((await loadSettlements(client, [orderId])).get(orderId) ?? []).length > 0;

      const tx: OrderTx = {
        get order() {
          return { ...order };
        },
        get participants() {
          return [...parts];
        },
        async upsertParticipant(p) {
          const res = await client.query(UPSERT_PARTICIPANT_SQL, participantParams(p));
          const saved = mapParticipant({ ...res.rows[0], user_name: p.userName });
          parts = parts.some((x) => x.userId === p.userId)
            ? parts.map((x) => (x.userId === p.userId ? saved : x))
            : [...parts, saved];
          return saved;
        },
        async removeParticipant(userId) {
          await client.query('DELETE FROM order_participants WHERE order_id = $1 AND user_id = $2', [orderId, userId]);
          parts = parts.filter((x) => x.userId !== userId);
        },
        async setStatus(status, patch = {}) {
          const next = {
            ...order,
            status,
            lockedAt: patch.lockedAt !== undefined ? patch.lockedAt : order.lockedAt,
            summary: patch.summary !== undefined ? patch.summary : order.summary,
            lockReport: patch.lockReport !== undefined ? patch.lockReport : order.lockReport,
            totalSavingsPaise: patch.totalSavingsPaise !== undefined ? patch.totalSavingsPaise : order.totalSavingsPaise,
          };
          await client.query(
            `UPDATE group_orders SET status = $2, locked_at = $3, summary = $4, lock_report = $5::jsonb, total_savings_paise = $6
             WHERE id = $1`,
            [orderId, next.status, next.lockedAt, next.summary, next.lockReport ? JSON.stringify(next.lockReport) : null, next.totalSavingsPaise],
          );
          order = next;
        },
        async createSettlements(rowsToInsert) {
          if (hasSettlement) throw new Error('settlement already exists for this order');
          for (const r of rowsToInsert) {
            await client.query(
              `INSERT INTO settlements (order_id, user_id, payee_id, amount_paise, savings_paise, status, paid_at, marked_by)
               VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $6 = 'PAID' THEN now() END, $7)`,
              [r.orderId, r.userId, r.payeeId, r.amountPaise, r.savingsPaise, r.status, r.markedBy ?? null],
            );
          }
        },
      };

      const result = await fn(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async updateSummary(orderId: string, summary: string, summarySource: 'template' | 'llm') {
    await this.pool.query(
      `UPDATE group_orders SET summary = $2,
         lock_report = CASE WHEN lock_report IS NULL THEN NULL ELSE jsonb_set(lock_report, '{summarySource}', to_jsonb($3::text)) END
       WHERE id = $1`,
      [orderId, summary, summarySource],
    );
  }

  async setPaymentStatus(orderId: string, userId: string, status: PaymentStatus, markedBy: string) {
    const res = await this.pool.query(
      `UPDATE settlements SET status = $3, paid_at = CASE WHEN $3 = 'PAID' THEN now() ELSE NULL END, marked_by = $4
       WHERE order_id = $1 AND user_id = $2`,
      [orderId, userId, status, markedBy],
    );
    return (res.rowCount ?? 0) > 0;
  }

  async savingsStats(sinceDays: number): Promise<SavingsStats> {
    const { rows } = await this.pool.query(
      `SELECT o.block_id, count(*)::int AS locked_orders, COALESCE(sum(o.total_savings_paise), 0)::bigint AS saved,
              COALESCE(sum(pc.cnt), 0)::int AS participants
         FROM group_orders o
         JOIN LATERAL (SELECT count(*) AS cnt FROM order_participants p WHERE p.order_id = o.id) pc ON TRUE
        WHERE o.status = 'locked' AND o.created_at > now() - make_interval(days => $1)
        GROUP BY o.block_id ORDER BY saved DESC`,
      [sinceDays],
    );
    return {
      lockedOrders: rows.reduce((a, r) => a + r.locked_orders, 0),
      participants: rows.reduce((a, r) => a + r.participants, 0),
      totalSavedPaise: rows.reduce((a, r) => a + Number(r.saved), 0),
      byBlock: rows.map((r) => ({ blockId: r.block_id, lockedOrders: r.locked_orders, totalSavedPaise: Number(r.saved) })),
    };
  }

  async blockStats(blockId: string, sinceDays: number) {
    const { rows } = await this.pool.query(
      `SELECT count(*)::int AS orders, COALESCE(sum(GREATEST(pc.cnt - 1, 0)), 0)::int AS joiners
       FROM group_orders o
       JOIN LATERAL (SELECT count(*) AS cnt FROM order_participants p WHERE p.order_id = o.id) pc ON TRUE
       WHERE o.block_id = $1 AND o.status = 'locked' AND o.created_at > now() - make_interval(days => $2)`,
      [blockId, sinceDays],
    );
    return { orders: rows[0]?.orders ?? 0, joiners: rows[0]?.joiners ?? 0 };
  }
}

class PgAiEvents implements AiEventsRepo {
  constructor(private db: Pool) {}
  async insert(e: NewAiEvent) {
    const { rows } = await this.db.query(
      `INSERT INTO ai_events (id, feature, model, latency_ms, prompt_tokens, completion_tokens, schema_valid, fallback_triggered, error_reason, user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [e.id, e.feature, e.model, e.latencyMs, e.promptTokens, e.completionTokens, e.schemaValid, e.fallbackTriggered, e.errorReason, e.userId],
    );
    return mapAiEvent(rows[0]!);
  }
  async recent(limit: number, since?: Date) {
    const { rows } = await this.db.query(
      `SELECT * FROM ai_events WHERE ($2::timestamptz IS NULL OR created_at >= $2) ORDER BY created_at DESC LIMIT $1`,
      [limit, since ?? null],
    );
    return rows.map(mapAiEvent);
  }
}

export function createPgDataLayer(pool: Pool): DataLayer {
  return {
    kind: 'postgres',
    users: new PgUsers(pool),
    tokens: new PgTokens(pool),
    catalog: new PgCatalog(pool),
    orders: new PgOrders(pool),
    aiEvents: new PgAiEvents(pool),
    ping: async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    close: () => pool.end(),
  };
}
