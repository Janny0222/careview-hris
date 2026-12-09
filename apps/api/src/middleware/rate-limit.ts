import type { RequestHandler } from 'express';
import { rateLimit, type Store } from 'express-rate-limit';
import { AppError } from '../utils/app-error.ts';

export interface LoginRateLimitOptions {
  /** Defaults to express-rate-limit's in-memory store (per process). */
  store?: Store;
  limit?: number;
  windowMs?: number;
}

/** 10 login requests per minute per IP; the 429 uses the standard error envelope. */
export function createLoginRateLimiter(opts: LoginRateLimitOptions = {}): RequestHandler {
  return rateLimit({
    windowMs: opts.windowMs ?? 60 * 1000,
    limit: opts.limit ?? 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    ...(opts.store && { store: opts.store }),
    handler: (_req, _res, next) => {
      next(new AppError(429, 'RATE_LIMITED', 'Too many requests, try again later'));
    },
  });
}
