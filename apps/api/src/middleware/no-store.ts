import type { RequestHandler } from 'express';

/**
 * API responses carry personal data (birth dates, salaries, import rows), and shared HR PCs keep
 * the browser's disk cache: nothing under /api/v1 may be stored. Download controllers set the
 * same header themselves.
 */
export const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
};
