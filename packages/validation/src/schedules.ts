import { SCHEDULE_TARGET_TYPES, SHIFT_TYPES, type ShiftType } from '@careview/shared';
import { z } from 'zod';
import { uuidSchema } from './common.ts';
import { isoDateSchema } from './employees.ts';

const version = z.number().int().min(1);
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm (24-hour)');
const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/** The longest calendar range a resolved-schedule query may ask for. */
export const MAX_SCHEDULE_RANGE_DAYS = 62;

/**
 * One day of a schedule or override. `crossesMidnight` is derived by the server (end not after
 * start), never sent.
 */
export const scheduleDayShape = {
  isRestDay: z.boolean(),
  startTime: timeSchema.nullable().optional(),
  endTime: timeSchema.nullable().optional(),
  breakMinutes: z.number().int().min(0).max(240).optional(),
  breakPaid: z.boolean().optional(),
  breakStart: timeSchema.nullable().optional(),
  expectedMinutes: z.number().int().min(0).max(960).optional(),
};

type DayInput = {
  isRestDay: boolean;
  startTime?: string | null | undefined;
  endTime?: string | null | undefined;
  breakMinutes?: number | undefined;
  breakPaid?: boolean | undefined;
  breakStart?: string | null | undefined;
  expectedMinutes?: number | undefined;
  flexCoreStart?: string | null | undefined;
  flexCoreEnd?: string | null | undefined;
};

/** Problems with one day's own fields (rest day carries nothing; a workday needs its times). */
export function dayShapeIssues(d: DayInput): string[] {
  const issues: string[] = [];
  if (d.isRestDay) {
    const carries =
      d.startTime ||
      d.endTime ||
      d.breakStart ||
      d.flexCoreStart ||
      d.flexCoreEnd ||
      d.breakPaid ||
      d.breakMinutes ||
      d.expectedMinutes;
    if (carries) issues.push('A rest day has no times, break or expected minutes');
    return issues;
  }
  if (!d.startTime || !d.endTime) issues.push('A workday needs a start and end time');
  if (d.expectedMinutes === undefined) issues.push('A workday needs expectedMinutes');
  if (Boolean(d.flexCoreStart) !== Boolean(d.flexCoreEnd)) {
    issues.push('Flexible core start and end go together');
  }
  return issues;
}

const scheduleDaySchema = z.strictObject({
  dayKey: z.number().int().min(1).max(31),
  ...scheduleDayShape,
  flexCoreStart: timeSchema.nullable().optional(),
  flexCoreEnd: timeSchema.nullable().optional(),
});
export type ScheduleDayInput = z.infer<typeof scheduleDaySchema>;

/**
 * Problems with a schedule's day set. FIXED and FLEXIBLE use ISO weekdays 1-7; ROTATING uses
 * 1..rotationLengthDays. Flexible core hours are only for FLEXIBLE. Every day key must be listed exactly once (rest days explicitly).
 */
export function scheduleDaysIssues(
  shiftType: ShiftType,
  rotationLengthDays: number | null | undefined,
  days: readonly ScheduleDayInput[],
): string[] {
  const issues: string[] = [];
  const maxKey = shiftType === 'ROTATING' ? (rotationLengthDays ?? 0) : 7;
  const seen = new Set<number>();
  for (const d of days) {
    if (seen.has(d.dayKey)) issues.push(`Day ${d.dayKey} is listed twice`);
    seen.add(d.dayKey);
    if (d.dayKey > maxKey) issues.push(`Day ${d.dayKey} is outside 1-${maxKey}`);
    for (const m of dayShapeIssues(d)) issues.push(`Day ${d.dayKey}: ${m}`);
    if (shiftType !== 'FLEXIBLE' && (d.flexCoreStart || d.flexCoreEnd)) {
      issues.push(`Day ${d.dayKey}: core hours are only for flexible schedules`);
    }
  }
  for (let k = 1; k <= maxKey; k += 1) {
    if (!seen.has(k)) issues.push(`Day ${k} is missing: list every day, rest days included`);
  }
  return issues;
}

export const createScheduleSchema = z
  .strictObject({
    code: z.string().trim().min(1).max(40),
    name: z.string().trim().min(1).max(120),
    shiftType: z.enum(SHIFT_TYPES),
    rotationLengthDays: z.number().int().min(1).max(31).nullable().optional(),
    otEligible: z.boolean().default(true),
    ndEligible: z.boolean().default(true),
    days: z.array(scheduleDaySchema).max(31),
  })
  .superRefine((v, ctx) => {
    const rotating = v.shiftType === 'ROTATING';
    if (rotating !== (v.rotationLengthDays != null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['rotationLengthDays'],
        message: rotating
          ? 'A rotating schedule needs rotationLengthDays (1-31)'
          : 'rotationLengthDays is only for rotating schedules',
      });
      return;
    }
    for (const message of scheduleDaysIssues(v.shiftType, v.rotationLengthDays, v.days)) {
      ctx.addIssue({ code: 'custom', path: ['days'], message });
    }
  });
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;

/** Code, shift type and rotation length are fixed once created; `days` replaces the whole set. */
export const updateScheduleSchema = z
  .strictObject({
    name: z.string().trim().min(1).max(120).optional(),
    otEligible: z.boolean().optional(),
    ndEligible: z.boolean().optional(),
    days: z.array(scheduleDaySchema).max(31).optional(),
    version,
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;

export const archiveScheduleSchema = z.strictObject({
  version,
  reason: z.string().trim().min(1).max(500).optional(),
});
export type ArchiveScheduleInput = z.infer<typeof archiveScheduleSchema>;

export const listSchedulesQuerySchema = z.strictObject({
  active: z.enum(['true', 'false']).optional(),
});
export type ListSchedulesQuery = z.infer<typeof listSchedulesQuerySchema>;

export const createScheduleAssignmentSchema = z
  .strictObject({
    targetType: z.enum(SCHEDULE_TARGET_TYPES),
    targetId: uuidSchema,
    scheduleId: uuidSchema,
    validFrom: isoDateSchema,
    validTo: isoDateSchema.nullable().optional(),
    rotationAnchorDate: isoDateSchema.nullable().optional(),
  })
  .refine((v) => !v.validTo || v.validTo >= v.validFrom, {
    path: ['validTo'],
    message: 'validTo must not be before validFrom',
  });
export type CreateScheduleAssignmentInput = z.infer<typeof createScheduleAssignmentSchema>;

export const updateScheduleAssignmentSchema = z
  .strictObject({
    scheduleId: uuidSchema.optional(),
    validFrom: isoDateSchema.optional(),
    validTo: isoDateSchema.nullable().optional(),
    rotationAnchorDate: isoDateSchema.nullable().optional(),
    version,
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateScheduleAssignmentInput = z.infer<typeof updateScheduleAssignmentSchema>;

export const listScheduleAssignmentsQuerySchema = z.strictObject({
  targetType: z.enum(SCHEDULE_TARGET_TYPES).optional(),
  targetId: uuidSchema.optional(),
  scheduleId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type ListScheduleAssignmentsQuery = z.infer<typeof listScheduleAssignmentsQuerySchema>;

export const createScheduleOverrideSchema = z
  .strictObject({
    employeeId: uuidSchema,
    workDate: isoDateSchema,
    ...scheduleDayShape,
    reason: z.string().trim().min(1).max(500),
  })
  .superRefine((v, ctx) => {
    for (const message of dayShapeIssues(v)) ctx.addIssue({ code: 'custom', message });
  });
export type CreateScheduleOverrideInput = z.infer<typeof createScheduleOverrideSchema>;

export const listScheduleOverridesQuerySchema = z.strictObject({
  employeeId: uuidSchema.optional(),
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
});
export type ListScheduleOverridesQuery = z.infer<typeof listScheduleOverridesQuerySchema>;

/** `from` and `to` are both required, `to` not before `from`, at most 62 days. */
export const resolvedScheduleQuerySchema = z
  .strictObject({ from: isoDateSchema, to: isoDateSchema })
  .refine((v) => v.to >= v.from, { path: ['to'], message: 'to must not be before from' })
  .refine((v) => dayNumber(v.to) - dayNumber(v.from) + 1 <= MAX_SCHEDULE_RANGE_DAYS, {
    path: ['to'],
    message: `The range cannot be longer than ${MAX_SCHEDULE_RANGE_DAYS} days`,
  });
export type ResolvedScheduleQuery = z.infer<typeof resolvedScheduleQuerySchema>;
