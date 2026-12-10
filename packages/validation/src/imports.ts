import {
  EMPLOYEE_IMPORT_FIELDS,
  IMPORT_BATCH_STATUSES,
  IMPORT_MODES,
  IMPORT_ROW_STATUSES,
  IMPORT_SENSITIVE_GROUPS,
  type ImportFieldKey,
} from '@careview/shared';
import { z } from 'zod';
import { uuidSchema } from './common.ts';

export const IMPORT_DATE_FORMATS = ['ISO', 'MDY', 'DMY'] as const;
export type ImportDateFormat = (typeof IMPORT_DATE_FORMATS)[number];

const fieldKeys = EMPLOYEE_IMPORT_FIELDS.map((f) => f.key) as [ImportFieldKey, ...ImportFieldKey[]];

/** Import field -> 0-based column index. Employee Number must be mapped. */
export const columnMappingSchema = z
  .partialRecord(z.enum(fieldKeys), z.number().int().min(0).max(255))
  .refine((m) => m.employeeNo !== undefined, {
    message: 'Employee Number must be mapped',
    path: ['employeeNo'],
  })
  // One column feeding two fields would stage the same value twice (e.g. one number as SSS and TIN).
  // The issue's path is the later field of the pair, so a client can show it at that field.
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
export type ColumnMapping = z.infer<typeof columnMappingSchema>;

/** `PUT /employee-imports/:id/mapping` */
export const importMappingSchema = z.strictObject({
  sheetName: z.string().min(1).max(200),
  headerRow: z.number().int().min(1).max(1000),
  mapping: columnMappingSchema,
  dateFormat: z.enum(IMPORT_DATE_FORMATS),
  version: z.number().int().min(1),
});
export type ImportMappingInput = z.infer<typeof importMappingSchema>;

/** `POST /employee-imports/:id/cancel` */
export const cancelImportSchema = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
});
export type CancelImportInput = z.infer<typeof cancelImportSchema>;

/**
 * `POST /employee-imports/:id/confirm`. Ticking a sensitive group (salary, gov IDs, status) needs
 * a reason of at least 10 characters (Decision 4).
 */
export const confirmImportSchema = z
  .strictObject({
    mode: z.enum(IMPORT_MODES),
    sensitiveGroups: z
      .array(z.enum(IMPORT_SENSITIVE_GROUPS))
      .max(IMPORT_SENSITIVE_GROUPS.length)
      .default([]),
    reason: z.string().trim().min(10).max(500).optional(),
    acknowledgeWarnings: z.literal(true),
    version: z.number().int().min(1),
  })
  .refine((v) => v.sensitiveGroups.length === 0 || v.reason !== undefined, {
    message: 'A reason is required when sensitive groups are selected',
    path: ['reason'],
  });
export type ConfirmImportInput = z.infer<typeof confirmImportSchema>;

const page = z.coerce.number().int().min(1).default(1);

/** `GET /employee-imports` */
export const listImportsQuerySchema = z.object({
  page,
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(IMPORT_BATCH_STATUSES).optional(),
});
export type ListImportsQuery = z.infer<typeof listImportsQuerySchema>;

/** `GET /employee-imports/:id/rows` */
export const importRowsQuerySchema = z.object({
  page,
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
  status: z.enum(IMPORT_ROW_STATUSES).optional(),
});
export type ImportRowsQuery = z.infer<typeof importRowsQuerySchema>;

const profileName = z.string().trim().min(1).max(120);

/** `POST /import-mapping-profiles`: copies the mapping and header signature of a batch. */
export const createMappingProfileSchema = z.strictObject({
  name: profileName,
  batchId: uuidSchema,
});
export type CreateMappingProfileInput = z.infer<typeof createMappingProfileSchema>;

/** `PATCH /import-mapping-profiles/:id` */
export const updateMappingProfileSchema = z
  .strictObject({
    name: profileName.optional(),
    mapping: columnMappingSchema.optional(),
    dateFormat: z.enum(IMPORT_DATE_FORMATS).optional(),
    version: z.number().int().min(1),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateMappingProfileInput = z.infer<typeof updateMappingProfileSchema>;
