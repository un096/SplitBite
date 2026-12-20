import { randomUUID } from 'node:crypto';
import type { DataLayer } from '../../data/types';
import type { GroupOrderWithParticipants, MenuItem, OrderLine, ParticipantSource, PaymentStatus, SplitMode } from '../../types';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../utils/errors';
import { formatINR } from '../../utils/money';
import { isNearby, type Locatable } from '../geo/haversine';
import type { PresenceStore } from '../geo/presence';
import { computeSplit } from '../split/splitCalculator';
import type { OrderCoordinator } from './orderCoordinator';
import type { OrderEvents } from './orderEvents';
import type { OrderView, OrderViews } from './orderView';

export interface ItemRequest {
  menuItemId: string;
  quantity: number;
}

export interface CreateOrderInput {
  restaurantId: string;
  blockId?: string | null;
  lat?: number | null;
  lng?: number | null;
  joinWindowSec: number;
  splitMode: SplitMode;
  items: ItemRequest[];
  tipPaise?: number;
  maxBudgetPaise?: number | null;
  source?: ParticipantSource;
}

export interface JoinOrderInput {
  items: ItemRequest[];
  tipPaise?: number;
  maxBudgetPaise?: number | null;
  source?: ParticipantSource;
}

export interface OrderEngineConfig {
  sharedTaxBps: number;
  foodTaxBps: number;
  maxParticipants: number;
  minJoinWindowSec: number;
  maxJoinWindowSec: number;
  defaultRadiusM: number;
}

export interface Scheduler {
  schedule(orderId: string, expiresAt: Date): Promise<void>;
  cancel(orderId: string): Promise<void>;
}

export interface Actor {
  id: string;
  name: string;
}

const MAX_LINES = 15;
const MAX_QTY = 20;

/** Server-side pricing: merges duplicate lines and reads every price from the menu (client prices are ignored). */
export function resolveItems(menu: MenuItem[], items: ItemRequest[]): { lines: OrderLine[]; subtotalPaise: number } {
  const byId = new Map(menu.map((m) => [m.id, m]));
  const qty = new Map<string, number>();
  const invalid: string[] = [];
  for (const it of items) {
    if (!byId.has(it.menuItemId)) invalid.push(it.menuItemId);
    else qty.set(it.menuItemId, Math.min(MAX_QTY, (qty.get(it.menuItemId) ?? 0) + it.quantity));
  }
  if (invalid.length) throw unprocessable('INVALID_ITEMS', 'Some items are not on this menu', { invalid });
  if (qty.size === 0) throw unprocessable('NO_ITEMS', 'Add at least one item');
  if (qty.size > MAX_LINES) throw unprocessable('TOO_MANY_ITEMS', `At most ${MAX_LINES} different items`);
  const lines: OrderLine[] = [...qty.entries()].map(([id, quantity]) => {
    const m = byId.get(id)!;
    return { menuItemId: id, name: m.name, unitPricePaise: m.pricePaise, quantity, lineTotalPaise: m.pricePaise * quantity };
  });
  return { lines, subtotalPaise: lines.reduce((a, l) => a + l.lineTotalPaise, 0) };
}

export class OrderService {
  private scheduler: Scheduler | null = null;

  constructor(
    private deps: {
      data: DataLayer;
      presence: PresenceStore;
      events: OrderEvents;
      views: OrderViews;
      coordinator: OrderCoordinator;
      config: OrderEngineConfig;
      now?: () => Date;
    },
  ) {}

  setScheduler(s: Scheduler) {
    this.scheduler = s;
  }

  private now() {
    return this.deps.now ? this.deps.now() : new Date();
  }

  private async load(orderId: string): Promise<GroupOrderWithParticipants> {
    const order = await this.deps.data.orders.get(orderId);
    if (!order) throw notFound('Order');
    return order;
  }

  private assertBudget(
    order: { splitMode: SplitMode; participants: { userId: string; itemsSubtotalPaise: number; tipPaise: number }[] },
    fees: ReturnType<OrderViews['fees']>,
    userId: string,
    maxBudgetPaise: number | null | undefined,
  ) {
    if (maxBudgetPaise == null) return;
    const split = computeSplit({ ...fees, mode: order.splitMode, participants: order.participants });
    const mine = split.shares.find((s) => s.userId === userId)!;
    if (mine.totalPaise > maxBudgetPaise) {
      throw unprocessable('BUDGET_EXCEEDED', `Your total would be ${formatINR(mine.totalPaise)}, above your ${formatINR(maxBudgetPaise)} budget`, {
        totalPaise: mine.totalPaise,
        maxBudgetPaise,
      });
    }
  }

  async create(actor: Actor, input: CreateOrderInput): Promise<OrderView> {
    const { data, views, config, presence, events } = this.deps;
    const restaurant = await views.restaurant(input.restaurantId);
    if (!restaurant || !restaurant.isActive) throw notFound('Restaurant');

    const user = await data.users.findById(actor.id);
    const blockId = input.blockId !== undefined ? input.blockId : (user?.hostelBlockId ?? null);
    const block = await views.block(blockId);
    if (blockId && !block) throw notFound('Hostel block');
    const lat = input.lat ?? block?.lat ?? null;
    const lng = input.lng ?? block?.lng ?? null;
    if (!blockId && (lat == null || lng == null)) {
      throw new AppError(400, 'LOCATION_REQUIRED', 'Pick a hostel block or share your location');
    }
    if (input.joinWindowSec < config.minJoinWindowSec || input.joinWindowSec > config.maxJoinWindowSec) {
      throw unprocessable('INVALID_WINDOW', `Join window must be ${config.minJoinWindowSec / 60}–${config.maxJoinWindowSec / 60} minutes`);
    }
    const hosting = (await data.orders.listOpen()).find((o) => o.creatorId === actor.id);
    if (hosting) throw conflict('ALREADY_HOSTING', 'You already have an open group order', { orderId: hosting.id });

    const { lines, subtotalPaise } = resolveItems(await data.catalog.getMenu(restaurant.id), input.items);
    const fees = views.fees(restaurant);
    const tipPaise = input.tipPaise ?? 0;
    this.assertBudget({ splitMode: input.splitMode, participants: [{ userId: actor.id, itemsSubtotalPaise: subtotalPaise, tipPaise }] }, fees, actor.id, input.maxBudgetPaise);

    const now = this.now();
    const orderId = randomUUID();
    const created = await data.orders.create(
      {
        id: orderId,
        restaurantId: restaurant.id,
        creatorId: actor.id,
        blockId,
        lat,
        lng,
        radiusM: config.defaultRadiusM,
        splitMode: input.splitMode,
        joinWindowSec: input.joinWindowSec,
        expiresAt: new Date(now.getTime() + input.joinWindowSec * 1000),
        createdAt: now,
      },
      {
        id: randomUUID(),
        orderId,
        userId: actor.id,
        userName: actor.name,
        items: lines,
        itemsSubtotalPaise: subtotalPaise,
        tipPaise,
        maxBudgetPaise: input.maxBudgetPaise ?? null,
        source: input.source ?? 'manual',
      },
    );
    await this.scheduler?.schedule(created.id, created.expiresAt);

    const view = await views.view(created, actor.id);
    const publicView = await views.view(created, null);
    const nearby = await presence.findNearby({ blockId, lat, lng, radiusM: config.defaultRadiusM, excludeUserIds: [actor.id] });
    if (nearby.length) {
      events.emit('nearby', {
        userIds: nearby,
        payload: {
          order: publicView,
          perPersonNowPaise: publicView.preview.perPersonNowPaise,
          perPersonIfJoinPaise: publicView.preview.perPersonIfJoinPaise,
          joinerSavingsPaise: publicView.preview.joinerSavingsPaise,
          serverNow: Date.now(),
        },
      });
    }
    return { ...view, notifiedCount: nearby.length } as OrderView & { notifiedCount: number };
  }

  /**
   * Atomic join: runs under the order's exclusive lock, so it either lands before the coordinator
   * locks the order or sees status != 'open' and is rejected. Re-joining updates your items.
   */
  async join(actor: Actor, orderId: string, input: JoinOrderInput): Promise<OrderView> {
    const { data, views, config, events } = this.deps;
    const snapshot = await this.load(orderId);
    const ctx = await views.context(snapshot);
    const { lines, subtotalPaise } = resolveItems(await data.catalog.getMenu(ctx.restaurant.id), input.items);
    const tipPaise = input.tipPaise ?? 0;
    const now = this.now();

    await data.orders.withOrderLock(orderId, async (tx) => {
      const order = tx.order;
      if (order.status !== 'open') throw conflict('ORDER_NOT_OPEN', `This order is already ${order.status}`);
      if (order.expiresAt.getTime() <= now.getTime()) throw conflict('JOIN_WINDOW_CLOSED', 'The join window has closed');
      const already = tx.participants.some((p) => p.userId === actor.id);
      if (!already && tx.participants.length >= config.maxParticipants) {
        throw conflict('ORDER_FULL', `This order already has ${config.maxParticipants} people`);
      }
      const nextParticipants = [
        ...tx.participants.filter((p) => p.userId !== actor.id).map((p) => ({ userId: p.userId, itemsSubtotalPaise: p.itemsSubtotalPaise, tipPaise: p.tipPaise })),
        { userId: actor.id, itemsSubtotalPaise: subtotalPaise, tipPaise },
      ];
      this.assertBudget({ splitMode: order.splitMode, participants: nextParticipants }, ctx.fees, actor.id, input.maxBudgetPaise);
      const existing = tx.participants.find((p) => p.userId === actor.id);
      await tx.upsertParticipant({
        id: existing?.id ?? randomUUID(),
        orderId,
        userId: actor.id,
        userName: actor.name,
        items: lines,
        itemsSubtotalPaise: subtotalPaise,
        tipPaise,
        maxBudgetPaise: input.maxBudgetPaise ?? null,
        source: input.source ?? 'manual',
      });
    });

    const updated = await this.load(orderId);
    events.emit('updated', { order: await views.view(updated, null) });
    return views.view(updated, actor.id);
  }

  /** PUT /orders/:id/items: replace your cart (add, change quantities or remove lines) before the timer ends. */
  async updateItems(actor: Actor, orderId: string, input: JoinOrderInput): Promise<OrderView> {
    const order = await this.load(orderId);
    if (!order.participants.some((p) => p.userId === actor.id)) throw notFound('Your participation');
    return this.join(actor, orderId, input);
  }

  /**
   * Marks one settlement row PAID / PENDING. Only the payee (order creator) or the person who owes can
   * change it; amounts never change (enforced again by a Postgres trigger).
   */
  async setPaymentStatus(actor: Actor, orderId: string, userId: string, status: PaymentStatus): Promise<OrderView> {
    const order = await this.load(orderId);
    if (order.status !== 'locked' || order.settlements.length === 0) throw conflict('NOT_SETTLED', 'Payments can be tracked once the order is locked');
    const row = order.settlements.find((s) => s.userId === userId);
    if (!row) throw notFound('Settlement row');
    if (actor.id !== order.creatorId && actor.id !== userId) throw forbidden('Only the organiser or the person who owes can update this');
    if (row.userId === row.payeeId) throw conflict('PAYEE_ROW', "The organiser's own share is paid to the restaurant directly");
    await this.deps.data.orders.setPaymentStatus(orderId, userId, status, actor.id);
    const updated = await this.load(orderId);
    const view = await this.deps.views.view(updated, null);
    this.deps.events.emit('settlement', { order: view });
    return this.deps.views.view(updated, actor.id);
  }

  async leave(actor: Actor, orderId: string): Promise<OrderView> {
    const { data, views, events } = this.deps;
    await this.load(orderId);
    await data.orders.withOrderLock(orderId, async (tx) => {
      if (tx.order.status !== 'open') throw conflict('ORDER_NOT_OPEN', `This order is already ${tx.order.status}`);
      if (tx.order.creatorId === actor.id) throw conflict('CREATOR_CANNOT_LEAVE', 'Cancel the order instead of leaving it');
      if (!tx.participants.some((p) => p.userId === actor.id)) throw notFound('Your participation');
      await tx.removeParticipant(actor.id);
    });
    const updated = await this.load(orderId);
    events.emit('updated', { order: await views.view(updated, null) });
    return views.view(updated, actor.id);
  }

  async cancel(actor: Actor, orderId: string): Promise<OrderView> {
    const { data, views, events } = this.deps;
    const order = await this.load(orderId);
    if (order.creatorId !== actor.id) throw forbidden('Only the creator can cancel this order');
    await data.orders.withOrderLock(orderId, async (tx) => {
      if (tx.order.status !== 'open') throw conflict('ORDER_NOT_OPEN', `This order is already ${tx.order.status}`);
      await tx.setStatus('cancelled', { lockedAt: this.now(), summary: `Cancelled by ${actor.name}.` });
    });
    await this.scheduler?.cancel(orderId);
    const updated = await this.load(orderId);
    const view = await views.view(updated, null);
    events.emit('closed', { order: view });
    return views.view(updated, actor.id);
  }

  /** Creator can lock before the timer ends (e.g. once enough people joined). */
  async lockNow(actor: Actor, orderId: string): Promise<OrderView> {
    const order = await this.load(orderId);
    if (order.creatorId !== actor.id) throw forbidden('Only the creator can lock this order');
    if (order.status !== 'open') throw conflict('ORDER_NOT_OPEN', `This order is already ${order.status}`);
    await this.deps.coordinator.lock(orderId, 'creator');
    await this.scheduler?.cancel(orderId);
    return this.deps.views.view(await this.load(orderId), actor.id);
  }

  async get(viewerId: string, orderId: string): Promise<OrderView> {
    return this.deps.views.view(await this.load(orderId), viewerId);
  }

  /** Open orders near the viewer: explicit location > live presence > home hostel block. */
  async listNearby(viewerId: string, loc?: Partial<Locatable>): Promise<OrderView[]> {
    const { data, presence, views } = this.deps;
    let where: Locatable | null =
      loc && (loc.blockId || (loc.lat != null && loc.lng != null))
        ? { blockId: loc.blockId ?? null, lat: loc.lat ?? null, lng: loc.lng ?? null }
        : null;
    if (!where) {
      const p = await presence.get(viewerId);
      if (p) where = p;
    }
    if (!where) {
      const user = await data.users.findById(viewerId);
      const block = await views.block(user?.hostelBlockId ?? null);
      if (block) where = { blockId: block.id, lat: block.lat, lng: block.lng };
    }
    const now = this.now().getTime();
    const open = await data.orders.listOpen();
    const visible = open.filter(
      (o) =>
        o.expiresAt.getTime() > now &&
        (o.participants.some((p) => p.userId === viewerId) || (where !== null && isNearby(o, where, o.radiusM))),
    );
    return Promise.all(visible.map((o) => views.view(o, viewerId)));
  }

  async listMine(viewerId: string, limit = 20): Promise<OrderView[]> {
    const orders = await this.deps.data.orders.listForUser(viewerId, limit);
    return Promise.all(orders.map((o) => this.deps.views.view(o, viewerId)));
  }
}
