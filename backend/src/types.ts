export type OrderStatus = 'open' | 'locked' | 'failed' | 'cancelled';
export type SplitMode = 'equal' | 'proportional';
export type ParticipantSource = 'manual' | 'ai';
export type AiFeature = 'parse_order' | 'join_predict' | 'lock_summary';

export interface HostelBlock {
  id: string;
  name: string;
  campus: string;
  lat: number;
  lng: number;
}

export interface Restaurant {
  id: string;
  name: string;
  cuisine: string;
  deliveryFeePaise: number;
  platformFeePaise: number;
  minOrderPaise: number;
  lat: number;
  lng: number;
  /** 0..1, share of campus orders historically going to this restaurant */
  popularity: number;
  avgPrepMin: number;
  isActive: boolean;
}

export interface MenuItem {
  id: string;
  restaurantId: string;
  name: string;
  pricePaise: number;
  isVeg: boolean;
  tags: string[];
  prepTimeMin: number;
  isAvailable: boolean;
}

export interface User {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  hostelBlockId: string | null;
  homeLat: number | null;
  homeLng: number | null;
  createdAt: Date;
}
export type PublicUser = Omit<User, 'passwordHash'>;

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  revokedReason: string | null;
  replacedBy: string | null;
  userAgent: string | null;
  createdAt: Date;
}

export type PaymentStatus = 'PENDING' | 'PAID';

/** Immutable "who owes the order creator what", written when an order locks. Only status changes later. */
export interface Settlement {
  orderId: string;
  userId: string;
  userName: string;
  payeeId: string;
  amountPaise: number;
  savingsPaise: number;
  status: PaymentStatus;
  paidAt: Date | null;
  markedBy: string | null;
}

export interface OrderLine {
  menuItemId: string;
  name: string;
  unitPricePaise: number;
  quantity: number;
  lineTotalPaise: number;
}

export interface Participant {
  id: string;
  orderId: string;
  userId: string;
  userName: string;
  items: OrderLine[];
  itemsSubtotalPaise: number;
  tipPaise: number;
  maxBudgetPaise: number | null;
  source: ParticipantSource;
  joinedAt: Date;
}

export interface GuardrailFlag {
  code: 'QUANTITY_OUTLIER' | 'SUBTOTAL_OUTLIER' | 'DUPLICATE_LINE' | 'SOLO_ORDER' | 'BUDGET_EXCEEDED' | 'MIN_ORDER_NOT_MET';
  severity: 'info' | 'warn' | 'block';
  userId?: string;
  message: string;
}

export interface ParticipantShare {
  userId: string;
  itemsSubtotalPaise: number;
  foodTaxPaise: number;
  deliveryFeeSharePaise: number;
  platformFeeSharePaise: number;
  sharedTaxSharePaise: number;
  sharedFeesTotalPaise: number;
  tipPaise: number;
  totalPaise: number;
  /** What this person would have paid in shared fees ordering alone, minus their share now */
  savingsPaise: number;
}

export interface SplitResult {
  mode: SplitMode;
  participantCount: number;
  deliveryFeePaise: number;
  platformFeePaise: number;
  sharedTaxPaise: number;
  sharedFeesTotalPaise: number;
  itemsTotalPaise: number;
  foodTaxTotalPaise: number;
  tipsTotalPaise: number;
  grandTotalPaise: number;
  shares: ParticipantShare[];
}

export interface LockReport {
  outcome: 'locked' | 'failed';
  reason: string | null;
  droppedParticipants: { userId: string; userName: string; reason: string }[];
  flags: GuardrailFlag[];
  split: SplitResult | null;
  summarySource: 'template' | 'llm';
  evaluatedAt: string;
}

export interface GroupOrder {
  id: string;
  restaurantId: string;
  creatorId: string;
  blockId: string | null;
  lat: number | null;
  lng: number | null;
  radiusM: number;
  status: OrderStatus;
  splitMode: SplitMode;
  joinWindowSec: number;
  expiresAt: Date;
  createdAt: Date;
  lockedAt: Date | null;
  summary: string | null;
  lockReport: LockReport | null;
  totalSavingsPaise: number;
}

export interface GroupOrderWithParticipants extends GroupOrder {
  participants: Participant[];
  settlements: Settlement[];
}

export interface AiEvent {
  id: string;
  createdAt: Date;
  feature: AiFeature;
  model: string;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  schemaValid: boolean;
  fallbackTriggered: boolean;
  errorReason: string | null;
  userId: string | null;
}
