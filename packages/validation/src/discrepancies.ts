import { DISCREPANCY_KINDS, DTR_SUPERSEDED_VOID_PREFIX, RESOLUTION_KINDS } from '@careview/shared';
import { z } from 'zod';
import { MAX_ATTENDANCE_RANGE_DAYS } from './attendance.ts';
import { uuidSchema } from './common.ts';
import { isoDateSchema } from './employees.ts';

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

const reasonSchema = z.string().trim().min(10).max(500);

/**
 * The discrepancy queue: either a payroll period (`periodId`) or a `from`/`to` range of at most
 * 62 days, never both.
 */
export const listDiscrepanciesQuerySchema = z
  .strictObject({
    periodId: uuidSchema.optional(),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    kind: z.enum(DISCREPANCY_KINDS).optional(),
    branchId: uuidSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .refine(
    (v) =>
      v.periodId !== undefined
        ? v.from === undefined && v.to === undefined
        : v.from !== undefined && v.to !== undefined,
    { path: ['periodId'], message: 'Give either periodId or both from and to' },
  )
  .refine((v) => v.from === undefined || v.to === undefined || v.to >= v.from, {
    path: ['to'],
    message: 'to must not be before from',
  })
  .refine(
    (v) =>
      v.from === undefined ||
      v.to === undefined ||
      dayNumber(v.to) - dayNumber(v.from) + 1 <= MAX_ATTENDANCE_RANGE_DAYS,
    {
      path: ['to'],
      message: `The range cannot be longer than ${MAX_ATTENDANCE_RANGE_DAYS} days`,
    },
  );
export type ListDiscrepanciesQuery = z.infer<typeof listDiscrepanciesQuerySchema>;

/** One day resolution per employee and work date; replacing one needs `replace: true`. */
export const createResolutionSchema = z.strictObject({
  employeeId: uuidSchema,
  workDate: isoDateSchema,
  kind: z.enum(RESOLUTION_KINDS),
  reason: reasonSchema,
  replace: z.boolean().optional(),
});
export type CreateResolutionInput = z.infer<typeof createResolutionSchema>;

/** Why a resolution or a void is removed. */
export const removalReasonSchema = z.strictObject({ reason: reasonSchema });
export type RemovalReasonInput = z.infer<typeof removalReasonSchema>;

/** A void reason may not start with the prefix reserved for import supersedes (any case). */
export const createLogVoidSchema = z.strictObject({
  logId: uuidSchema,
  reason: reasonSchema.refine((r) => !r.toLowerCase().startsWith(DTR_SUPERSEDED_VOID_PREFIX), {
    message: `A void reason may not start with "${DTR_SUPERSEDED_VOID_PREFIX.trim()}" (reserved for imports)`,
  }),
});
export type CreateLogVoidInput = z.infer<typeof createLogVoidSchema>;

export const logVoidParamsSchema = z.strictObject({ logId: uuidSchema });

/**
 * Approves a period's attendance (a background job). Unmatched logs in the period block it unless
 * `acceptUnmatched` is true, which needs a reason.
 */
export const approveAttendanceSchema = z
  .strictObject({
    version: z.number().int().min(1),
    acceptUnmatched: z.boolean().optional(),
    reason: reasonSchema.optional(),
  })
  .refine((v) => !v.acceptUnmatched || v.reason !== undefined, {
    path: ['reason'],
    message: 'A reason is required to accept unmatched logs',
  });
export type ApproveAttendanceInput = z.infer<typeof approveAttendanceSchema>;

export const reopenAttendanceSchema = z.strictObject({ reason: reasonSchema });
export type ReopenAttendanceInput = z.infer<typeof reopenAttendanceSchema>;
