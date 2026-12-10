import { pino } from 'pino';
import { env } from '../config/env.ts';

/** Never logged in clear: credentials, session cookies and tokens. */
export const REDACT_PATHS: readonly string[] = [
  'req.headers.cookie',
  'req.headers.authorization',
  'req.headers["x-csrf-token"]',
  // pino-http logs res.getHeaders() on "request completed": Set-Cookie carries cv_at, cv_rt,
  // cv_csrf and cv_mfa.
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.refreshToken',
  '*.mfaSecret',
  '*.recoveryCodes',
  '*.totp',
  '*.sss',
  '*.philhealth',
  '*.pagibig',
  '*.tin',
  '*.accountNo',
  '*.bankAccountNo',
  '*.baseRate',
];

/** Builds a logger with the production redaction rules; tests pass their own destination. */
export function createLogger(
  level: pino.LevelWithSilent = env.NODE_ENV === 'test' ? 'silent' : 'info',
  destination?: pino.DestinationStream,
): pino.Logger {
  const options: pino.LoggerOptions = {
    level,
    redact: { paths: [...REDACT_PATHS], censor: '[REDACTED]' },
  };
  return destination ? pino(options, destination) : pino(options);
}

export const logger: pino.Logger = createLogger();
