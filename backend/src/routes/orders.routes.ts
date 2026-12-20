import { Router } from 'express';
import type { Container } from '../container';
import { ordersController } from '../controllers/ordersController';
import { CreateOrderSchema, JoinOrderSchema, NearbyQuerySchema, PaymentStatusSchema } from '../controllers/schemas';
import { requireAuth } from '../middleware/auth';
import { validateBody, validateQuery } from '../middleware/validate';

export function ordersRoutes(c: Container): Router {
  const r = Router();
  const ctrl = ordersController(c.orders);
  r.use(requireAuth(c.auth));
  r.post('/', validateBody(CreateOrderSchema), ctrl.create);
  r.get('/nearby', validateQuery(NearbyQuerySchema), ctrl.nearby);
  r.get('/mine', ctrl.mine);
  r.get('/:id', ctrl.get);
  r.post('/:id/join', validateBody(JoinOrderSchema), ctrl.join);
  r.put('/:id/items', validateBody(JoinOrderSchema), ctrl.updateItems);
  r.patch('/:id/settlements/:userId', validateBody(PaymentStatusSchema), ctrl.setPayment);
  r.post('/:id/leave', ctrl.leave);
  r.post('/:id/cancel', ctrl.cancel);
  r.post('/:id/lock', ctrl.lock);
  return r;
}
