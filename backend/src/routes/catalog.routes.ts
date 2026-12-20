import { Router } from 'express';
import type { Container } from '../container';
import { catalogController } from '../controllers/catalogController';

export function catalogRoutes(c: Container): Router {
  const r = Router();
  const ctrl = catalogController(c);
  r.get('/meta/config', ctrl.config);
  r.get('/zones', ctrl.zones);
  r.get('/restaurants', ctrl.restaurants);
  r.get('/restaurants/:id', ctrl.restaurant);
  return r;
}
