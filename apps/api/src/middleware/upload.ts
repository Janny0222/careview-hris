import type { RequestHandler } from 'express';
import multer from 'multer';
import { env } from '../config/env.ts';
import { AppError } from '../utils/app-error.ts';

/**
 * One file part, buffered in memory (documents are capped at `maxBytes`). Anything over the cap
 * is `413 PAYLOAD_TOO_LARGE`; other malformed multipart input is `400 VALIDATION_FAILED`.
 * A request that is not multipart passes through with no `req.file`.
 */
export function singleUpload(field = 'file', maxBytes = env.UPLOAD_MAX_BYTES): RequestHandler {
  const handler = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBytes, files: 1, fields: 10, fieldSize: 16 * 1024, parts: 12 },
    defParamCharset: 'utf8',
  }).single(field);
  return (req, res, next) => {
    handler(req, res, (err?: unknown) => {
      if (!err) return next();
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return next(new AppError(413, 'PAYLOAD_TOO_LARGE', 'The file is too large'));
        }
        return next(new AppError(400, 'VALIDATION_FAILED', 'Invalid upload'));
      }
      return next(err);
    });
  };
}
