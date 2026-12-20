import cors from 'cors';
import express, { type Express } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { corsOptions } from './config/cors';
import type { Container } from './container';
import { errorHandler, notFoundHandler } from './middleware/error';
import { apiRoutes, healthRoutes } from './routes';
import { logger } from './utils/logger';

export function createApp(c: Container): Express {
  const app = express();
  app.set('trust proxy', 1); // behind Render's proxy: needed for correct req.ip in rate limiting
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors(corsOptions(c.env.CORS_ORIGINS)));
  app.use(express.json({ limit: '32kb' }));
  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/health' },
      // One compact line per request: no headers (they carry bearer tokens and add noise to free-tier log quotas).
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }),
  );

  app.use(healthRoutes(c));
  app.get('/', (_req, res) => {
    res.json({ name: 'SplitBite API', version: c.env.APP_VERSION, health: '/health' });
  });
  app.use('/api', apiRoutes(c));

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
