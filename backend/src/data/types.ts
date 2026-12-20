import type {
  AiEvent,
  GroupOrder,
  GroupOrderWithParticipants,
  HostelBlock,
  LockReport,
  MenuItem,
  OrderStatus,
  Participant,
  PaymentStatus,
  RefreshTokenRecord,
  Restaurant,
  Settlement,
  User,
} from '../types';

export type NewUser = Omit<User, 'createdAt' | 'homeLat' | 'homeLng'> & { homeLat?: number | null; homeLng?: number | null };
export type NewGroupOrder = Omit<GroupOrder, 'lockedAt' | 'summary' | 'lockReport' | 'status' | 'totalSavingsPaise'>;
export type NewSettlement = Omit<Settlement, 'paidAt' | 'markedBy' | 'userName'> & { userName: string; markedBy?: string | null };
export type NewRefreshToken = Omit<RefreshTokenRecord, 'revokedAt' | 'revokedReason' | 'replacedBy' | 'createdAt'>;
export type NewParticipant = Omit<Participant, 'joinedAt'>;
export type NewAiEvent = Omit<AiEvent, 'createdAt'>;

export interface UsersRepo {
  create(user: NewUser): Promise<User>;
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  updateLocation(id: string, loc: { hostelBlockId?: string | null; homeLat?: number | null; homeLng?: number | null }): Promise<void>;
}

export interface TokensRepo {
  insert(token: NewRefreshToken): Promise<void>;
  findByHash(tokenHash: string): Promise<RefreshTokenRecord | null>;
  revoke(id: string, reason: string, replacedBy?: string | null): Promise<void>;
  revokeFamily(familyId: string, reason: string): Promise<number>;
}

export interface CatalogRepo {
  listBlocks(): Promise<HostelBlock[]>;
  getBlock(id: string): Promise<HostelBlock | null>;
  listRestaurants(): Promise<Restaurant[]>;
  getRestaurant(id: string): Promise<Restaurant | null>;
  getMenu(restaurantId: string): Promise<MenuItem[]>;
}

/**
 * Everything inside `withOrderLock` runs while holding an exclusive lock on one order:
 * Postgres: a transaction with `SELECT ... FOR UPDATE`; memory: a keyed mutex + copy-on-write.
 * Throwing inside the callback rolls back every change made through the tx.
 */
export interface OrderTx {
  readonly order: GroupOrder;
  readonly participants: readonly Participant[];
  upsertParticipant(p: NewParticipant): Promise<Participant>;
  removeParticipant(userId: string): Promise<void>;
  setStatus(
    status: OrderStatus,
    patch?: { lockedAt?: Date | null; summary?: string | null; lockReport?: LockReport | null; totalSavingsPaise?: number },
  ): Promise<void>;
  /** Written once, inside the lock transaction. */
  createSettlements(rows: NewSettlement[]): Promise<void>;
}

export interface OrdersRepo {
  create(order: NewGroupOrder, creator: NewParticipant): Promise<GroupOrderWithParticipants>;
  get(id: string): Promise<GroupOrderWithParticipants | null>;
  listOpen(): Promise<GroupOrderWithParticipants[]>;
  listForUser(userId: string, limit: number): Promise<GroupOrderWithParticipants[]>;
  /** Open orders whose join window has elapsed (used by the expiry sweeper). */
  listDueForLock(now: Date): Promise<string[]>;
  withOrderLock<T>(orderId: string, fn: (tx: OrderTx) => Promise<T>): Promise<T>;
  /** Updates only the summary text after the lock transaction committed (LLM polish runs outside the lock). */
  updateSummary(orderId: string, summary: string, summarySource: 'template' | 'llm'): Promise<void>;
  /** Historical join stats for a block in an hour window, used by the join predictor. */
  blockStats(blockId: string, sinceDays: number): Promise<{ orders: number; joiners: number }>;
  /** Only the payment status of an existing settlement row can change. Returns false if no such row. */
  setPaymentStatus(orderId: string, userId: string, status: PaymentStatus, markedBy: string): Promise<boolean>;
  /** Platform-wide savings for the insights page. */
  savingsStats(sinceDays: number): Promise<SavingsStats>;
}

export interface SavingsStats {
  lockedOrders: number;
  participants: number;
  totalSavedPaise: number;
  byBlock: { blockId: string | null; lockedOrders: number; totalSavedPaise: number }[];
}

export interface AiEventsRepo {
  insert(event: NewAiEvent): Promise<AiEvent>;
  recent(limit: number, since?: Date): Promise<AiEvent[]>;
}

export interface DataLayer {
  readonly kind: 'postgres' | 'memory';
  users: UsersRepo;
  tokens: TokensRepo;
  catalog: CatalogRepo;
  orders: OrdersRepo;
  aiEvents: AiEventsRepo;
  ping(): Promise<boolean>;
  close(): Promise<void>;
}
