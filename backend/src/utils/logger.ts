import pino from 'pino';

export const logger = pino({
  level: process.env.LOG_LEVEL ?? (process.env.NODE_ENV === 'test' ? 'silent' : 'info'),
  base: { service: 'splitbite-api' },
  redact: ['req.headers.authorization', 'password', 'passwordHash', '*.password'],
});

export type Logger = typeof logger;
