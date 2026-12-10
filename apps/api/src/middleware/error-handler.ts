import { randomUUID } from 'node:crypto';
import type { ErrorRequestHandler } from 'express';
import type { Logger } from 'pino';
import { AppError } from '../utils/app-error.ts';

function bodyParserError(err: unknown): AppError | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const type = (err as { type?: unknown }).type;
  if (type === 'entity.too.large') {
    return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body too large');
  }
  if (type === 'entity.parse.failed') {
    return new AppError(400, 'VALIDATION_FAILED', 'Malformed JSON body');
  }
  return undefined;
}

/**
 * Postgres aborts one side of a deadlock (40P01) or a serialization failure (40001). Both mean
 * another change won the race, so the client may simply retry: 409, never 500.
 */
const CONCURRENCY_CODES = new Set(['40P01', '40001']);

function concurrencyError(err: unknown): AppError | undefined {
  const code = (err as { parent?: { code?: unknown } } | null)?.parent?.code;
  if (typeof code !== 'string' || !CONCURRENCY_CODES.has(code)) return undefined;
  return new AppError(
    409,
    'CONCURRENT_UPDATE',
    'Another change was saved at the same time. Please retry.',
  );
}

export function errorHandler(logger: Logger): ErrorRequestHandler {
  // Express identifies error handlers by arity (4 args).
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (rawErr, req, res, _next) => {
    // Body parsing runs before requestId, so the id may be missing.
    let correlationId = req.id === undefined ? undefined : String(req.id);
    if (correlationId === undefined) {
      correlationId = randomUUID();
      res.setHeader('X-Request-Id', correlationId);
    }
    const err =
      rawErr instanceof AppError
        ? rawErr
        : (bodyParserError(rawErr) ?? concurrencyError(rawErr) ?? rawErr);
    if (err instanceof AppError) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined && { details: err.details }),
          correlationId,
        },
      });
      return;
    }
    logger.error({ err, correlationId }, 'unhandled error');
    res.status(500).json({
      error: { code: 'INTERNAL', message: 'Internal server error', correlationId },
    });
  };
}
