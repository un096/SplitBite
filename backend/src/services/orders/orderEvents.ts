import { EventEmitter } from 'node:events';
import type { OrderView } from './orderView';

export interface NearbyOrderPayload {
  order: OrderView;
  /** shared-fee numbers for the popup: "₹X per person now -> ₹Y if you join" */
  perPersonNowPaise: number;
  perPersonIfJoinPaise: number;
  joinerSavingsPaise: number;
  serverNow: number;
}

export interface OrderEventMap {
  nearby: { userIds: string[]; payload: NearbyOrderPayload };
  updated: { order: OrderView };
  closed: { order: OrderView };
  settlement: { order: OrderView };
  summary: { orderId: string; summary: string; source: 'llm' | 'template'; serverNow: number };
}

/** Domain events emitted by order services; the Socket.IO layer (or a test) subscribes. */
export class OrderEvents {
  private emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(50);
  }
  emit<K extends keyof OrderEventMap>(event: K, data: OrderEventMap[K]): void {
    this.emitter.emit(event, data);
  }
  on<K extends keyof OrderEventMap>(event: K, listener: (data: OrderEventMap[K]) => void): () => void {
    this.emitter.on(event, listener);
    return () => this.emitter.off(event, listener);
  }
}
