import type { ZodType } from 'zod';
import { AppError } from './app-error.ts';

/** Parses input or throws 400 VALIDATION_FAILED with paths and messages only (no values echoed). */
export function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => ({ path: i.path, message: i.message }));
    throw new AppError(400, 'VALIDATION_FAILED', 'Invalid request', details);
  }
  return parsed.data;
}
