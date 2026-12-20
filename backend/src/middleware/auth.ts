import type { NextFunction, Request, Response } from 'express';
import type { AuthService, AuthUser } from '../services/authService';
import { unauthorized } from '../utils/errors';

const USER_KEY = Symbol('authUser');
type WithUser = Request & { [USER_KEY]?: AuthUser };

/** Bearer access token -> req user. Checks signature, expiry, token type and the logout blacklist. */
export function requireAuth(auth: AuthService) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return next(unauthorized());
    try {
      (req as WithUser)[USER_KEY] = await auth.verifyAccess(token);
      next();
    } catch (err) {
      next(err);
    }
  };
}

/** The authenticated user; only call behind `requireAuth`. */
export function authUser(req: Request): AuthUser {
  const user = (req as WithUser)[USER_KEY];
  if (!user) throw unauthorized();
  return user;
}
