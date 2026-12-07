import { pino } from 'pino';
import { env } from '../config/env.ts';

export const logger: pino.Logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : 'info',
  redact: {
    paths: [
      'req.headers.cookie',
      'req.headers.authorization',
      '*.password',
      '*.token',
      '*.refreshToken',
      '*.mfaSecret',
      '*.recoveryCodes',
      '*.totp',
    ],
    censor: '[REDACTED]',
  },
});
