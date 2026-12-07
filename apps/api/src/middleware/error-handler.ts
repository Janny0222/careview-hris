import type { ErrorRequestHandler } from 'express';
import type { Logger } from 'pino';
import { AppError } from '../utils/app-error.ts';

export function errorHandler(logger: Logger): ErrorRequestHandler {
  // Express identifies error handlers by arity (4 args).
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return (err, req, res, _next) => {
    const correlationId = String(req.id);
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
