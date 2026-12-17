import {
  DTR_DAILY_FIELDS,
  DTR_FORMATS,
  DTR_RAW_FIELDS,
  IMPORT_BATCH_STATUSES,
  type DtrFieldKey,
} from '@careview/shared';
import { z } from 'zod';
import { isoDateSchema } from './employees.ts';
import { IMPORT_DATE_FORMATS } from './imports.ts';

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/** Longest DTR import range, both ends included (migration 0023 checks the same). */
export const MAX_DTR_RANGE_DAYS = 31;

const fieldKeys = [...new Set([...DTR_RAW_FIELDS, ...DTR_DAILY_FIELDS].map((f) => f.key))] as [
  DtrFieldKey,
  ...DtrFieldKey[],
];

/**
 * DTR field -> 0-based column index; one column per field. Which fields a format accepts and
 * requires is checked against the batch's format by the service.
 */
export const dtrColumnMappingSchema = z
  .partialRecord(z.enum(fieldKeys), z.number().int().min(0).max(255))
  .refine((m) => m.employeeNo !== undefined, {
    message: 'Employee Number must be mapped',
    path: ['employeeNo'],
  })
  .superRefine((m, ctx) => {
    const seen = new Set<number>();
    for (const [field, column] of Object.entries(m)) {
      if (seen.has(column)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Each column can be mapped to one field only',
          path: [field],
        });
      }
      seen.add(column);
    }
  });
export type DtrColumnMapping = z.infer<typeof dtrColumnMappingSchema>;

/** The multipart text fields of `POST /attendance-imports` (the file is the `file` part). */
export const dtrUploadSchema = z
  .strictObject({
    format: z.enum(DTR_FORMATS),
    rangeStart: isoDateSchema,
    rangeEnd: isoDateSchema,
  })
  .refine((v) => v.rangeEnd >= v.rangeStart, {
    path: ['rangeEnd'],
    message: 'rangeEnd must not be before rangeStart',
  })
  .refine((v) => dayNumber(v.rangeEnd) - dayNumber(v.rangeStart) + 1 <= MAX_DTR_RANGE_DAYS, {
    path: ['rangeEnd'],
    message: `The range cannot be longer than ${MAX_DTR_RANGE_DAYS} days`,
  });
export type DtrUploadInput = z.infer<typeof dtrUploadSchema>;

/** `PUT /attendance-imports/:id/mapping` */
export const dtrMappingSchema = z.strictObject({
  sheetName: z.string().min(1).max(200),
  headerRow: z.number().int().min(1).max(1000),
  mapping: dtrColumnMappingSchema,
  dateFormat: z.enum(IMPORT_DATE_FORMATS),
  version: z.number().int().min(1),
});
export type DtrMappingInput = z.infer<typeof dtrMappingSchema>;

/** `GET /attendance-imports/template` and `GET /attendance-imports/mapping-profiles` */
export const dtrTemplateQuerySchema = z.object({ format: z.enum(DTR_FORMATS) });
export const dtrProfilesQuerySchema = z.object({ format: z.enum(DTR_FORMATS).optional() });
export type DtrProfilesQuery = z.infer<typeof dtrProfilesQuerySchema>;

/** `GET /attendance-imports` */
export const listDtrImportsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(IMPORT_BATCH_STATUSES).optional(),
  format: z.enum(DTR_FORMATS).optional(),
});
export type ListDtrImportsQuery = z.infer<typeof listDtrImportsQuerySchema>;

/**
 * `POST /attendance-imports/:id/confirm`. `overrideReason` is required when the same file
 * (sha256) was already confirmed for an overlapping range (doc 08 §6).
 */
export const confirmDtrImportSchema = z.strictObject({
  reviewedWarnings: z.literal(true),
  overrideReason: z.string().trim().min(1).max(500).optional(),
  version: z.number().int().min(1),
});
export type ConfirmDtrImportInput = z.infer<typeof confirmDtrImportSchema>;

/** `GET /attendance/unmatched-logs`: imported logs whose employee number matched no one. */
export const unmatchedLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type UnmatchedLogsQuery = z.infer<typeof unmatchedLogsQuerySchema>;

/** `POST /attendance/unmatched-logs/relink`: every unmatched number, or only this one. */
export const relinkLogsSchema = z.strictObject({
  employeeNoRaw: z.string().trim().min(1).max(100).optional(),
});
export type RelinkLogsInput = z.infer<typeof relinkLogsSchema>;
