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
    const err = rawErr instanceof AppError ? rawErr : (bodyParserError(rawErr) ?? rawErr);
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
