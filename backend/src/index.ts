import http from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';
import { Server } from 'socket.io';
import { createApp } from './app';
import { corsOptions } from './config/cors';
import { loadEnv } from './config/env';
import { buildContainer } from './container';
import { attachSockets } from './sockets';
import { logger } from './utils/logger';

async function main() {
  const env = loadEnv();
  const c = await buildContainer(env);
  const app = createApp(c);
  const server = http.createServer(app);

  const useRedisAdapter = env.SOCKET_REDIS_ADAPTER && !!env.REDIS_URL;
  const io = new Server(server, {
    cors: corsOptions(env.CORS_ORIGINS),
    pingInterval: 25_000,
    pingTimeout: 20_000,
    // Replays missed events after short network drops (in-memory adapter only).
    ...(useRedisAdapter ? {} : { connectionStateRecovery: { maxDisconnectionDuration: 2 * 60_000 } }),
  });
  let pub: Redis | null = null;
  let sub: Redis | null = null;
  if (useRedisAdapter) {
    pub = new Redis(env.REDIS_URL!);
    sub = pub.duplicate();
    io.adapter(createAdapter(pub, sub));
    logger.info('socket.io redis adapter enabled (multi-instance fan-out)');
  }
  attachSockets(io, c);
  c.scheduler.start();

  server.listen(env.PORT, () => {
    logger.info({ port: env.PORT, data: c.data.kind, redis: !!c.redis, llm: c.llm.model }, 'SplitBite API listening');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref();
    io.close();
    server.close();
    await c.close();
    await Promise.all([pub?.quit(), sub?.quit()].map((p) => p?.catch(() => undefined)));
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
