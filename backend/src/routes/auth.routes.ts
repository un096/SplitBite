import { Router } from 'express';
import type { Container } from '../container';
import { authController } from '../controllers/authController';
import { LoginSchema, LogoutSchema, RefreshSchema, RegisterSchema, UpdateMeSchema } from '../controllers/schemas';
import { requireAuth } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { validateBody } from '../middleware/validate';

export function authRoutes(c: Container): Router {
  const r = Router();
  const ctrl = authController(c.auth);
  const limiter = rateLimit({
    store: c.rateLimitStore, name: 'auth', limit: c.env.AUTH_RATE_LIMIT_PER_MIN, windowMs: 60_000, key: (req) => req.ip ?? 'unknown',
  });
  r.post('/register', limiter, validateBody(RegisterSchema), ctrl.register);
  r.post('/login', limiter, validateBody(LoginSchema), ctrl.login);
  r.post('/refresh', limiter, validateBody(RefreshSchema), ctrl.refresh);
  r.post('/logout', requireAuth(c.auth), validateBody(LogoutSchema), ctrl.logout);
  r.get('/me', requireAuth(c.auth), ctrl.me);
  r.patch('/me', requireAuth(c.auth), validateBody(UpdateMeSchema), ctrl.updateMe);
  return r;
}
