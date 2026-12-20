import type { Request, Response } from 'express';
import type { z } from 'zod';
import { authUser } from '../middleware/auth';
import type { OrderService } from '../services/orders/orderService';
import type { CreateOrderSchema, JoinOrderSchema, NearbyQuerySchema, PaymentStatusSchema } from './schemas';

export function ordersController(orders: OrderService) {
  return {
    async create(req: Request, res: Response) {
      res.status(201).json({ order: await orders.create(authUser(req), req.body as z.infer<typeof CreateOrderSchema>) });
    },
    async nearby(req: Request, res: Response) {
      const q = res.locals.query as z.infer<typeof NearbyQuerySchema>;
      res.json({ orders: await orders.listNearby(authUser(req).id, q), serverNow: Date.now() });
    },
    async mine(req: Request, res: Response) {
      res.json({ orders: await orders.listMine(authUser(req).id), serverNow: Date.now() });
    },
    async get(req: Request, res: Response) {
      res.json({ order: await orders.get(authUser(req).id, String(req.params.id)) });
    },
    async join(req: Request, res: Response) {
      res.json({ order: await orders.join(authUser(req), String(req.params.id), req.body as z.infer<typeof JoinOrderSchema>) });
    },
    async updateItems(req: Request, res: Response) {
      res.json({ order: await orders.updateItems(authUser(req), String(req.params.id), req.body as z.infer<typeof JoinOrderSchema>) });
    },
    async setPayment(req: Request, res: Response) {
      const { status } = req.body as z.infer<typeof PaymentStatusSchema>;
      res.json({ order: await orders.setPaymentStatus(authUser(req), String(req.params.id), String(req.params.userId), status) });
    },
    async leave(req: Request, res: Response) {
      res.json({ order: await orders.leave(authUser(req), String(req.params.id)) });
    },
    async cancel(req: Request, res: Response) {
      res.json({ order: await orders.cancel(authUser(req), String(req.params.id)) });
    },
    async lock(req: Request, res: Response) {
      res.json({ order: await orders.lockNow(authUser(req), String(req.params.id)) });
    },
  };
}
