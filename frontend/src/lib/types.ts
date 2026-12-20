// Mirrors the backend's API shapes. All money is integer paise.
export type OrderStatus = 'open' | 'locked' | 'failed' | 'cancelled';
export type SplitMode = 'equal' | 'proportional';
export type PaymentStatus = 'PENDING' | 'PAID';

export interface User {
  id: string; name: string; email: string; hostelBlockId: string | null;
  homeLat: number | null; homeLng: number | null; createdAt: string;
}
export interface Session { user: User; accessToken: string; accessExpiresAt: string; refreshToken: string; refreshExpiresAt: string }
export interface HostelBlock { id: string; name: string; campus: string; lat: number; lng: number }
export interface Zone extends HostelBlock { onlineCount: number; openOrders: number }
export interface Fees { deliveryFeePaise: number; platformFeePaise: number; sharedTaxBps: number; foodTaxBps: number }
export interface Restaurant {
  id: string; name: string; cuisine: string; deliveryFeePaise: number; platformFeePaise: number;
  minOrderPaise: number; popularity: number; avgPrepMin: number; fees: Fees;
}
export interface MenuItem { id: string; restaurantId: string; name: string; pricePaise: number; isVeg: boolean; tags: string[]; prepTimeMin: number }
export interface OrderLine { menuItemId: string; name: string; unitPricePaise: number; quantity: number; lineTotalPaise: number }

export interface ParticipantShare {
  userId: string; itemsSubtotalPaise: number; foodTaxPaise: number; deliveryFeeSharePaise: number;
  platformFeeSharePaise: number; sharedTaxSharePaise: number; sharedFeesTotalPaise: number;
  tipPaise: number; totalPaise: number; savingsPaise: number;
}
export interface SplitResult {
  mode: SplitMode; participantCount: number; deliveryFeePaise: number; platformFeePaise: number;
  sharedTaxPaise: number; sharedFeesTotalPaise: number; itemsTotalPaise: number; foodTaxTotalPaise: number;
  tipsTotalPaise: number; grandTotalPaise: number; shares: ParticipantShare[];
}
export interface GuardrailFlag { code: string; severity: 'info' | 'warn' | 'block'; userId?: string; message: string }
export interface LockReport {
  outcome: 'locked' | 'failed'; reason: string | null;
  droppedParticipants: { userId: string; userName: string; reason: string }[];
  flags: GuardrailFlag[]; split: SplitResult | null; summarySource: 'template' | 'llm'; evaluatedAt: string;
}
export interface OrderParticipant {
  userId: string; userName: string; items: OrderLine[]; itemsSubtotalPaise: number; tipPaise: number;
  maxBudgetPaise: number | null; source: 'manual' | 'ai'; joinedAt: string;
}
export interface SettlementRow {
  userId: string; userName: string; amountPaise: number; savingsPaise: number; status: PaymentStatus; paidAt: string | null; isPayee: boolean;
}
export interface Settlement { payeeId: string; payeeName: string; rows: SettlementRow[]; collectedPaise: number; outstandingPaise: number }
export interface OrderView {
  id: string; status: OrderStatus;
  restaurant: { id: string; name: string; cuisine: string; minOrderPaise: number };
  block: { id: string; name: string } | null;
  radiusM: number; creatorId: string; creatorName: string; splitMode: SplitMode; joinWindowSec: number;
  expiresAt: string; createdAt: string; lockedAt: string | null;
  participants: OrderParticipant[]; participantCount: number;
  fees: { deliveryFeePaise: number; platformFeePaise: number; sharedTaxPaise: number; sharedFeesTotalPaise: number };
  preview: { perPersonNowPaise: number; perPersonIfJoinPaise: number; joinerSavingsPaise: number };
  split: SplitResult | null; summary: string | null; lockReport: LockReport | null;
  settlement: Settlement | null; totalSavingsPaise: number; serverNow: number;
}
export interface NearbyOrderPayload {
  order: OrderView; perPersonNowPaise: number; perPersonIfJoinPaise: number; joinerSavingsPaise: number; serverNow: number;
}

/** POST /api/ai/parse-order (snake_case contract; money in paise). */
export interface ParsedItem { menu_item_id: string; name: string; qty: number; price: number; line_total: number; confidence: number }
export interface ParseOrderResult {
  status: 'ok' | 'needs_review' | 'fallback'; source: 'llm' | 'heuristic'; items: ParsedItem[];
  unmatched: { text: string; reason: 'not_on_menu' | 'ambiguous'; candidates?: string[] }[];
  max_budget: number | null; dietary_tags: string[]; notes: string | null; subtotal: number;
  within_budget: boolean | null; warnings: string[]; fallback_reason: string | null;
  meta: { model: string; latency_ms: number; schema_valid: boolean; ai_event_id: string | null };
}
export interface Prediction {
  model: string; hourLocal: number; peakLabel: string; demand: number; onlineNeighbours: number;
  windowMin: number; recommendedWindowMin: number; joinProbabilityPct: number; groupOf3ProbabilityPct: number;
  expectedJoiners: number; rationale: string; hourly: { hour: number; joinProbabilityPct: number }[];
}
export interface GuardrailCheck { name: string; passed: boolean; message: string }
export interface OrderSummary {
  orderId: string; status: OrderStatus; preview: boolean; checks: GuardrailCheck[]; flags: GuardrailFlag[];
  dropped: { userId: string; userName: string; reason: string }[]; summary: string; summarySource: 'template' | 'llm';
  split: SplitResult | null;
}
export interface AiEvent {
  id: string; createdAt: string; feature: string; model: string; latencyMs: number; promptTokens: number | null;
  completionTokens: number | null; schemaValid: boolean; fallbackTriggered: boolean; errorReason: string | null;
}
export interface FeatureMetrics {
  feature: string; calls: number; p50LatencyMs: number; p95LatencyMs: number; schemaValidRate: number;
  fallbackRate: number; avgPromptTokens: number | null; topErrors: { reason: string; count: number }[];
}
export interface AiMetrics { windowHours: number; totalCalls: number; features: FeatureMetrics[]; recent: AiEvent[] }
export interface SavingsStats {
  windowDays: number; lockedOrders: number; participants: number; totalSavedPaise: number; avgGroupSize: number;
  byBlock: { blockId: string | null; blockName: string; lockedOrders: number; totalSavedPaise: number }[];
}
export interface AppConfig {
  blocks: HostelBlock[]; minJoinWindowSec: number; maxJoinWindowSec: number; maxParticipants: number;
  defaultRadiusM: number; llm: { enabled: boolean; model: string };
  demo: { password: string; users: { name: string; email: string; hostelBlockId: string }[] } | null;
}
