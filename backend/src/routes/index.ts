import { Router } from 'express';
import type { Container } from '../container';
import { healthController } from '../controllers/healthController';
import { aiRoutes } from './ai.routes';
import { authRoutes } from './auth.routes';
import { catalogRoutes } from './catalog.routes';
import { ordersRoutes } from './orders.routes';

export function healthRoutes(c: Container): Router {
  const r = Router();
  r.get('/health', healthController(c).health);
  return r;
}

export function apiRoutes(c: Container): Router {
  const r = Router();
  r.use('/auth', authRoutes(c));
  r.use('/', catalogRoutes(c));
  r.use('/orders', ordersRoutes(c));
  r.use('/ai', aiRoutes(c));
  return r;
}
