import { z } from 'zod';

/**
 * A uuid in canonical lowercase. Postgres matches uuids case-insensitively, so ids compared or
 * used as keys in code must be normalised first.
 */
export const uuidSchema = z.uuid().transform((s) => s.toLowerCase());
