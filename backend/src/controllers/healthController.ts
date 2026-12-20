import type { Request, Response } from 'express';
import type { Container } from '../container';

const startedAt = Date.now();

export function healthController(c: Container) {
  return {
    async health(_req: Request, res: Response) {
      const [dbOk, redisOk] = await Promise.all([c.data.ping(), c.presence.ping()]);
      const ok = dbOk && redisOk;
      res.status(ok ? 200 : 503).json({
        status: ok ? 'ok' : 'degraded',
        version: c.env.APP_VERSION,
        uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        time: new Date().toISOString(),
        checks: {
          database: { driver: c.data.kind, ok: dbOk },
          redis: { driver: c.redis ? 'redis' : 'memory', ok: redisOk },
          llm: { enabled: c.llm.enabled, model: c.llm.model },
        },
      });
    },
  };
}
