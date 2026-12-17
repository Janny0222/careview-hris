import { CORRECTION_STATUSES } from '@careview/shared';
import { z } from 'zod';
import { manualLogTimeSchema } from './attendance.ts';
import { isoDateSchema } from './employees.ts';

/** Largest correction proof file (pdf, png or jpeg). */
export const CORRECTION_PROOF_MAX_BYTES = 5 * 1024 * 1024;

const noteSchema = z.string().trim().min(1).max(500);

/** Multipart sends `logs` as JSON text; a JSON body sends the array itself. */
const jsonText = (v: unknown) => {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return v;
  }
};

/**
 * `POST /me/attendance/corrections` (JSON, or multipart with an optional `proof` file part): the
 * IN/OUT logs that should exist on `workDate` (Manila wall times on the work date or the day
 * after). The employee always comes from the session: unknown fields (an `employeeId` naming
 * someone else) are stripped and ignored, never honoured.
 */
export const createCorrectionSchema = z.object({
  workDate: isoDateSchema,
  logs: z.preprocess(
    jsonText,
    z
      .array(z.strictObject({ at: manualLogTimeSchema, type: z.enum(['IN', 'OUT']) }))
      .min(1)
      .max(10),
  ),
  reason: z.string().trim().min(10).max(500),
  note: z.preprocess((v) => (v === '' ? undefined : v), noteSchema.optional()),
});
export type CreateCorrectionInput = z.infer<typeof createCorrectionSchema>;

const page = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
};

/** `GET /attendance/corrections` (the review inbox). */
export const listCorrectionsQuerySchema = z.strictObject({
  status: z.enum(CORRECTION_STATUSES).optional(),
  ...page,
});
export type ListCorrectionsQuery = z.infer<typeof listCorrectionsQuerySchema>;

/** `GET /me/attendance/corrections`: unknown parameters are stripped (session employee only). */
export const ownCorrectionsQuerySchema = z.object({
  status: z.enum(CORRECTION_STATUSES).optional(),
  ...page,
});
export type OwnCorrectionsQuery = z.infer<typeof ownCorrectionsQuerySchema>;

export const approveCorrectionSchema = z.strictObject({
  version: z.number().int().min(1),
  note: noteSchema.optional(),
});
export type ApproveCorrectionInput = z.infer<typeof approveCorrectionSchema>;

/** A rejection always tells the employee why. */
export const rejectCorrectionSchema = z.strictObject({
  version: z.number().int().min(1),
  note: noteSchema,
});
export type RejectCorrectionInput = z.infer<typeof rejectCorrectionSchema>;
