import type {
  GroupOrderWithParticipants,
  HostelBlock,
  LockReport,
  OrderLine,
  OrderStatus,
  ParticipantSource,
  PaymentStatus,
  Restaurant,
  SplitMode,
  SplitResult,
} from '../../types';
import { computeSplit, feePreview, type FeeConfig } from '../split/splitCalculator';

/** API / socket representation of a group order. Budgets of other people are never exposed. */
export interface OrderView {
  id: string;
  status: OrderStatus;
  restaurant: { id: string; name: string; cuisine: string; minOrderPaise: number };
  block: { id: string; name: string } | null;
  lat: number | null;
  lng: number | null;
  radiusM: number;
  creatorId: string;
  creatorName: string;
  splitMode: SplitMode;
  joinWindowSec: number;
  expiresAt: string;
  createdAt: string;
  lockedAt: string | null;
  participants: {
    userId: string;
    userName: string;
    items: OrderLine[];
    itemsSubtotalPaise: number;
    tipPaise: number;
    maxBudgetPaise: number | null;
    source: ParticipantSource;
    joinedAt: string;
  }[];
  participantCount: number;
  fees: { deliveryFeePaise: number; platformFeePaise: number; sharedTaxPaise: number; sharedFeesTotalPaise: number };
  preview: { perPersonNowPaise: number; perPersonIfJoinPaise: number; joinerSavingsPaise: number };
  split: SplitResult | null;
  summary: string | null;
  lockReport: LockReport | null;
  /** Immutable "who owes whom" once locked; null while open. */
  settlement: {
    payeeId: string;
    payeeName: string;
    rows: { userId: string; userName: string; amountPaise: number; savingsPaise: number; status: PaymentStatus; paidAt: string | null; isPayee: boolean }[];
    collectedPaise: number;
    outstandingPaise: number;
  } | null;
  totalSavingsPaise: number;
  serverNow: number;
}

export function feeConfigFor(restaurant: Restaurant, taxes: { sharedTaxBps: number; foodTaxBps: number }): FeeConfig {
  return {
    deliveryFeePaise: restaurant.deliveryFeePaise,
    platformFeePaise: restaurant.platformFeePaise,
    sharedTaxBps: taxes.sharedTaxBps,
    foodTaxBps: taxes.foodTaxBps,
  };
}

export function toOrderView(
  order: GroupOrderWithParticipants,
  ctx: { restaurant: Restaurant; block: HostelBlock | null; fees: FeeConfig; viewerId: string | null; now?: number },
): OrderView {
  const count = Math.max(1, order.participants.length);
  const preview = feePreview(ctx.fees, count);
  let split: SplitResult | null = null;
  if (order.status === 'open' && order.participants.length > 0) {
    split = computeSplit({
      ...ctx.fees,
      mode: order.splitMode,
      participants: order.participants.map((p) => ({ userId: p.userId, itemsSubtotalPaise: p.itemsSubtotalPaise, tipPaise: p.tipPaise })),
    });
  } else if (order.lockReport?.split) {
    split = order.lockReport.split;
  }
  const creator = order.participants.find((p) => p.userId === order.creatorId);
  return {
    id: order.id,
    status: order.status,
    restaurant: { id: ctx.restaurant.id, name: ctx.restaurant.name, cuisine: ctx.restaurant.cuisine, minOrderPaise: ctx.restaurant.minOrderPaise },
    block: ctx.block ? { id: ctx.block.id, name: ctx.block.name } : null,
    lat: order.lat,
    lng: order.lng,
    radiusM: order.radiusM,
    creatorId: order.creatorId,
    creatorName: creator?.userName ?? 'A student',
    splitMode: order.splitMode,
    joinWindowSec: order.joinWindowSec,
    expiresAt: order.expiresAt.toISOString(),
    createdAt: order.createdAt.toISOString(),
    lockedAt: order.lockedAt ? new Date(order.lockedAt).toISOString() : null,
    participants: order.participants.map((p) => ({
      userId: p.userId,
      userName: p.userName,
      items: p.items,
      itemsSubtotalPaise: p.itemsSubtotalPaise,
      tipPaise: p.tipPaise,
      maxBudgetPaise: p.userId === ctx.viewerId ? p.maxBudgetPaise : null,
      source: p.source,
      joinedAt: new Date(p.joinedAt).toISOString(),
    })),
    participantCount: order.participants.length,
    fees: {
      deliveryFeePaise: ctx.fees.deliveryFeePaise,
      platformFeePaise: ctx.fees.platformFeePaise,
      sharedTaxPaise: preview.sharedFeesTotalPaise - ctx.fees.deliveryFeePaise - ctx.fees.platformFeePaise,
      sharedFeesTotalPaise: preview.sharedFeesTotalPaise,
    },
    preview: {
      perPersonNowPaise: preview.perPersonNowPaise,
      perPersonIfJoinPaise: preview.perPersonIfJoinPaise,
      joinerSavingsPaise: preview.joinerSavingsPaise,
    },
    split,
    summary: order.summary,
    lockReport: order.lockReport,
    settlement: order.settlements.length
      ? {
          payeeId: order.creatorId,
          payeeName: creator?.userName ?? order.settlements.find((s) => s.userId === order.creatorId)?.userName ?? 'Organiser',
          rows: order.settlements.map((s) => ({
            userId: s.userId,
            userName: s.userName,
            amountPaise: s.amountPaise,
            savingsPaise: s.savingsPaise,
            status: s.status,
            paidAt: s.paidAt ? new Date(s.paidAt).toISOString() : null,
            isPayee: s.userId === s.payeeId,
          })),
          collectedPaise: order.settlements.filter((s) => s.userId !== s.payeeId && s.status === 'PAID').reduce((a, s) => a + s.amountPaise, 0),
          outstandingPaise: order.settlements.filter((s) => s.userId !== s.payeeId && s.status === 'PENDING').reduce((a, s) => a + s.amountPaise, 0),
        }
      : null,
    totalSavingsPaise: order.totalSavingsPaise,
    serverNow: ctx.now ?? Date.now(),
  };
}

export interface OrderContext {
  restaurant: Restaurant;
  block: HostelBlock | null;
  fees: FeeConfig;
}

/** Loads restaurant/block/fees for orders (catalog rows are tiny and static, so they are cached). */
export class OrderViews {
  private restaurants = new Map<string, Restaurant>();
  private blocks = new Map<string, HostelBlock>();

  constructor(
    private catalog: { getRestaurant(id: string): Promise<Restaurant | null>; getBlock(id: string): Promise<HostelBlock | null> },
    private taxes: { sharedTaxBps: number; foodTaxBps: number },
  ) {}

  async restaurant(id: string): Promise<Restaurant | null> {
    const cached = this.restaurants.get(id);
    if (cached) return cached;
    const r = await this.catalog.getRestaurant(id);
    if (r) this.restaurants.set(id, r);
    return r;
  }

  async block(id: string | null): Promise<HostelBlock | null> {
    if (!id) return null;
    const cached = this.blocks.get(id);
    if (cached) return cached;
    const b = await this.catalog.getBlock(id);
    if (b) this.blocks.set(id, b);
    return b;
  }

  fees(restaurant: Restaurant): FeeConfig {
    return feeConfigFor(restaurant, this.taxes);
  }

  async context(order: { restaurantId: string; blockId: string | null }): Promise<OrderContext> {
    const restaurant = await this.restaurant(order.restaurantId);
    if (!restaurant) throw new Error(`restaurant ${order.restaurantId} missing for order`);
    return { restaurant, block: await this.block(order.blockId), fees: this.fees(restaurant) };
  }

  async view(order: GroupOrderWithParticipants, viewerId: string | null): Promise<OrderView> {
    return toOrderView(order, { ...(await this.context(order)), viewerId });
  }
}
