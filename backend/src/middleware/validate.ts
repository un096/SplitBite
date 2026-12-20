import type { NextFunction, Request, Response } from 'express';
import type { z } from 'zod';
import { badRequest } from '../utils/errors';

const formatIssues = (error: z.ZodError) =>
  error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));

export function validateBody<S extends z.ZodType>(schema: S) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) return next(badRequest('Invalid request body', formatIssues(parsed.error)));
    req.body = parsed.data;
    next();
  };
}

/** Express 5 makes req.query a getter, so parsed query values are stored on res.locals.query. */
export function validateQuery<S extends z.ZodType>(schema: S) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(req.query ?? {});
    if (!parsed.success) return next(badRequest('Invalid query parameters', formatIssues(parsed.error)));
    res.locals.query = parsed.data;
    next();
  };
}
