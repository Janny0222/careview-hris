import { ATTENDANCE_FLAGS, ATTENDANCE_STATUSES } from '@careview/shared';
import { z } from 'zod';
import { uuidSchema } from './common.ts';
import { isoDateSchema } from './employees.ts';

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/** Longest date range a records query, `/me/attendance` or a processing request may cover. */
export const MAX_ATTENDANCE_RANGE_DAYS = 62;
/** Employees per `attendance-process` job. */
export const ATTENDANCE_PROCESS_CHUNK = 50;

const rangeFields = { from: isoDateSchema, to: isoDateSchema };
const validRange = (v: { from: string; to: string }) => v.to >= v.from;
const shortRange = (v: { from: string; to: string }) =>
  dayNumber(v.to) - dayNumber(v.from) + 1 <= MAX_ATTENDANCE_RANGE_DAYS;
const range = <T extends z.ZodRawShape>(shape: T) =>
  z
    .strictObject({ ...rangeFields, ...shape })
    .refine((v) => validRange(v as { from: string; to: string }), {
      path: ['to'],
      message: 'to must not be before from',
    })
    .refine((v) => shortRange(v as { from: string; to: string }), {
      path: ['to'],
      message: `The range cannot be longer than ${MAX_ATTENDANCE_RANGE_DAYS} days`,
    });

export const listAttendanceRecordsQuerySchema = range({
  employeeId: uuidSchema.optional(),
  branchId: uuidSchema.optional(),
  departmentId: uuidSchema.optional(),
  status: z.enum(ATTENDANCE_STATUSES).optional(),
  flag: z.enum(ATTENDANCE_FLAGS).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListAttendanceRecordsQuery = z.infer<typeof listAttendanceRecordsQuerySchema>;

/**
 * `/me/attendance`: the employee always comes from the session. Unknown parameters (an
 * `employeeId` naming someone else) are stripped and ignored, never honoured.
 */
export const ownAttendanceQuerySchema = z
  .object(rangeFields)
  .refine(validRange, { path: ['to'], message: 'to must not be before from' })
  .refine(shortRange, {
    path: ['to'],
    message: `The range cannot be longer than ${MAX_ATTENDANCE_RANGE_DAYS} days`,
  });
export type OwnAttendanceQuery = z.infer<typeof ownAttendanceQuerySchema>;

export const attendanceRecordParamsSchema = z.strictObject({
  employeeId: uuidSchema,
  workDate: isoDateSchema,
});
export type AttendanceRecordParams = z.infer<typeof attendanceRecordParamsSchema>;

export const processAttendanceSchema = range({
  employeeIds: z.array(uuidSchema).min(1).max(1000).optional(),
});
export type ProcessAttendanceInput = z.infer<typeof processAttendanceSchema>;

const reasonSchema = z.string().trim().min(10).max(500);

/**
 * A manual log time: Manila wall time `YYYY-MM-DDTHH:mm[:ss]`, or an ISO instant with an
 * explicit offset. Wall times without an offset are always Asia/Manila.
 */
export const manualLogTimeSchema = z.iso.datetime({ local: true, offset: true });

export const manualLogsSchema = z.strictObject({
  employeeId: uuidSchema,
  workDate: isoDateSchema,
  logs: z
    .array(z.strictObject({ at: manualLogTimeSchema, type: z.enum(['IN', 'OUT']) }))
    .min(1)
    .max(10),
  reason: reasonSchema,
});
export type ManualLogsInput = z.infer<typeof manualLogsSchema>;
