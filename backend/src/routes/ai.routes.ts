import { Router } from 'express';
import type { Container } from '../container';
import { aiController } from '../controllers/aiController';
import { MetricsQuerySchema, OrderSummarySchema, ParseOrderSchema, PredictQuerySchema } from '../controllers/schemas';
import { authUser, requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { validateBody, validateQuery } from '../middleware/validate';

export function aiRoutes(c: Container): Router {
  const r = Router();
  const ctrl = aiController(c);
  r.use(requireAuth(c.auth));
  // LLM calls cost money/quota: limit per user, not per IP (hostel Wi-Fi shares one IP).
  const llmLimiter = rateLimit({
    store: c.rateLimitStore, name: 'ai', limit: c.env.AI_RATE_LIMIT_PER_MIN, windowMs: 60_000, key: (req) => authUser(req).id,
  });
  r.post('/parse-order', llmLimiter, validateBody(ParseOrderSchema), ctrl.parseOrder);
  r.get('/predict-window', validateQuery(PredictQuerySchema), ctrl.predictWindow);
  r.get('/predict-join', validateQuery(PredictQuerySchema), ctrl.predictWindow);
  r.post('/order-summary', llmLimiter, validateBody(OrderSummarySchema), ctrl.orderSummary);
  r.get('/metrics', validateQuery(MetricsQuerySchema), ctrl.metrics);
  return r;
}
