import type { ScheduleTargetType, ShiftType } from '@careview/shared';
import { addDays, isoWeekday, type ShiftDay, type ShiftInstance } from '@careview/payroll-engine';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

/*
 * Shift resolution for an employee on a work date:
 *   1. a `schedule_overrides` row for (employee, date) wins (source OVERRIDE);
 *   2. otherwise the assignment covering the date, most specific first:
 *      employee > department > branch (department and branch are the employee's own on that
 *      date, from `employment_history`);
 *   3. no assignment and no override: no shift (null) and the engine flags NO_SCHEDULE.
 * FIXED and FLEXIBLE schedules pick the day by ISO weekday (Mon = 1 .. Sun = 7); ROTATING ones
 * by the positive modulo of the days since the assignment's anchor date. Every schedule lists all its
 * day keys (validated on write); a missing one throws. An override has no OT/ND flags of its own: it inherits them from the
 * schedule the assignment would have given that date (both true when there is none).
 */

const DAY_MS = 86_400_000;

/** Calendar days from `from` to `to` (negative when `to` is earlier); no instants involved. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);

export { addDays, isoWeekday };

/** Rotation day (1..length) of `date`; dates before the anchor wrap around (positive modulo). */
export function rotationDayKey(anchorDate: string, length: number, date: string): number {
  const diff = daysBetween(anchorDate, date);
  return (((diff % length) + length) % length) + 1;
}

export const REST_SHIFT_DAY: ShiftDay = {
  isRestDay: true,
  startTime: null,
  endTime: null,
  crossesMidnight: false,
  breakMinutes: 0,
  breakPaid: false,
  breakStart: null,
  expectedMinutes: 0,
  flexCoreStart: null,
  flexCoreEnd: null,
};

/** Key of a resolved shift in the map `resolveShifts` returns. */
export const shiftKey = (employeeId: string, workDate: string): string =>
  `${employeeId}|${workDate}`;

export interface ResolutionSchedule {
  id: string;
  code: string;
  shiftType: ShiftType;
  rotationLengthDays: number | null;
  otEligible: boolean;
  ndEligible: boolean;
  days: Map<number, ShiftDay>;
}

export interface ResolutionAssignment {
  targetType: ScheduleTargetType;
  targetId: string;
  scheduleId: string;
  validFrom: string;
  validTo: string | null;
  rotationAnchorDate: string | null;
}

export interface ResolutionEmployment {
  employeeId: string;
  validFrom: string;
  validTo: string | null;
  branchId: string;
  departmentId: string;
}

export interface ResolutionOverride {
  employeeId: string;
  workDate: string;
  day: ShiftDay;
}

/** Everything `resolveFromData` needs, loaded with a fixed number of queries. */
export interface ResolutionData {
  schedules: Map<string, ResolutionSchedule>;
  assignments: ResolutionAssignment[];
  employment: ResolutionEmployment[];
  overrides: ResolutionOverride[];
}

const covers = (r: { validFrom: string; validTo: string | null }, d: string): boolean =>
  r.validFrom <= d && (r.validTo === null || r.validTo >= d);

/**
 * A schedule lists every day key explicitly (validated on write), so a missing key means the
 * stored data broke that invariant: fail loudly instead of guessing a rest day.
 */
function scheduleDay(schedule: ResolutionSchedule, dayKey: number): ShiftDay {
  const day = schedule.days.get(dayKey);
  if (!day) throw new Error(`Schedule ${schedule.code} has no day ${dayKey} (incomplete day set)`);
  return day;
}

/** Pure resolution: no I/O, so the rules are testable without a database. */
export function resolveFromData(
  data: ResolutionData,
  employeeIds: readonly string[],
  from: string,
  to: string,
): Map<string, ShiftInstance> {
  const result = new Map<string, ShiftInstance>();
  if (to < from || employeeIds.length === 0) return result;

  const assignmentsByTarget = new Map<string, ResolutionAssignment[]>();
  for (const a of data.assignments) {
    const key = `${a.targetType}|${a.targetId}`;
    const list = assignmentsByTarget.get(key);
    if (list) list.push(a);
    else assignmentsByTarget.set(key, [a]);
  }
  const employmentByEmployee = new Map<string, ResolutionEmployment[]>();
  for (const e of data.employment) {
    const list = employmentByEmployee.get(e.employeeId);
    if (list) list.push(e);
    else employmentByEmployee.set(e.employeeId, [e]);
  }
  const overrideByKey = new Map(data.overrides.map((o) => [shiftKey(o.employeeId, o.workDate), o]));

  const assignmentFor = (
    type: ScheduleTargetType,
    id: string,
    d: string,
  ): ResolutionAssignment | undefined =>
    assignmentsByTarget.get(`${type}|${id}`)?.find((a) => covers(a, d));

  const span = daysBetween(from, to);
  for (const employeeId of employeeIds) {
    const employment = employmentByEmployee.get(employeeId) ?? [];
    for (let n = 0; n <= span; n += 1) {
      const workDate = addDays(from, n);
      const job = employment.find((e) => covers(e, workDate));
      const assignment =
        assignmentFor('EMPLOYEE', employeeId, workDate) ??
        (job && assignmentFor('DEPARTMENT', job.departmentId, workDate)) ??
        (job && assignmentFor('BRANCH', job.branchId, workDate));
      const schedule = assignment ? data.schedules.get(assignment.scheduleId) : undefined;

      const override = overrideByKey.get(shiftKey(employeeId, workDate));
      if (override) {
        result.set(shiftKey(employeeId, workDate), {
          workDate,
          scheduleId: null,
          scheduleCode: null,
          source: 'OVERRIDE',
          day: override.day,
          otEligible: schedule?.otEligible ?? true,
          ndEligible: schedule?.ndEligible ?? true,
        });
        continue;
      }
      if (!assignment || !schedule) continue;

      const dayKey =
        schedule.shiftType === 'ROTATING'
          ? rotationDayKey(
              assignment.rotationAnchorDate ?? assignment.validFrom,
              schedule.rotationLengthDays ?? 1,
              workDate,
            )
          : isoWeekday(workDate);
      result.set(shiftKey(employeeId, workDate), {
        workDate,
        scheduleId: schedule.id,
        scheduleCode: schedule.code,
        source: 'ASSIGNMENT',
        day: scheduleDay(schedule, dayKey),
        otEligible: schedule.otEligible,
        ndEligible: schedule.ndEligible,
      });
    }
  }
  return result;
}

type Row = Record<string, unknown>;
const time = (col: string) => `to_char(${col}, 'HH24:MI')`;
const date = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;

/** Assignments that touch `[from, to]` for the employees, their departments or their branches. */
const ASSIGNMENT_SCOPE = `valid_from <= CAST(:to AS date)
  AND (valid_to IS NULL OR valid_to >= CAST(:from AS date))
  AND ((target_type = 'EMPLOYEE' AND target_id IN (:ids))
    OR (target_type = 'DEPARTMENT' AND target_id IN (SELECT department_id FROM employment_history
        WHERE employee_id IN (:ids) AND valid_from <= CAST(:to AS date)
          AND (valid_to IS NULL OR valid_to >= CAST(:from AS date))))
    OR (target_type = 'BRANCH' AND target_id IN (SELECT branch_id FROM employment_history
        WHERE employee_id IN (:ids) AND valid_from <= CAST(:to AS date)
          AND (valid_to IS NULL OR valid_to >= CAST(:from AS date)))))`;

/**
 * The only batched employment lookup (employees/ has per-employee and "today" queries only): the
 * employment_history rows of the employees that touch `[from, to]`, one query for any number of
 * employees. Also used for an employee's branch on a date (`/me/holidays`).
 */
export function loadEmployment(
  employeeIds: readonly string[],
  from: string,
  to: string,
  t?: Transaction,
): Promise<ResolutionEmployment[]> {
  return sequelize.query<ResolutionEmployment>(
    `SELECT employee_id AS "employeeId", ${date('valid_from')} AS "validFrom",
       ${date('valid_to')} AS "validTo", branch_id AS "branchId", department_id AS "departmentId"
     FROM employment_history
     WHERE employee_id IN (:ids) AND valid_from <= CAST(:to AS date)
       AND (valid_to IS NULL OR valid_to >= CAST(:from AS date))`,
    {
      replacements: { ids: [...employeeIds], from, to },
      type: QueryTypes.SELECT,
      ...(t ? { transaction: t } : {}),
    },
  );
}

/**
 * Loads the resolution data in exactly four queries, whatever the range or employee count:
 * employment rows, assignments, schedules with their days, and overrides.
 */
export async function loadResolutionData(
  employeeIds: readonly string[],
  from: string,
  to: string,
  t?: Transaction,
): Promise<ResolutionData> {
  const base = {
    replacements: { ids: [...employeeIds], from, to },
    type: QueryTypes.SELECT,
  } as const;
  const opts = t ? { ...base, transaction: t } : base;

  const employment = await loadEmployment(employeeIds, from, to, t);
  const assignments = await sequelize.query<ResolutionAssignment>(
    `SELECT target_type AS "targetType", target_id AS "targetId", schedule_id AS "scheduleId",
       ${date('valid_from')} AS "validFrom", ${date('valid_to')} AS "validTo",
       ${date('rotation_anchor_date')} AS "rotationAnchorDate"
     FROM schedule_assignments WHERE ${ASSIGNMENT_SCOPE}`,
    opts,
  );
  const scheduleRows = await sequelize.query<Row>(
    `SELECT s.id, s.code, s.shift_type AS "shiftType", s.rotation_length_days AS "rotationLength",
       s.ot_eligible AS "otEligible", s.nd_eligible AS "ndEligible", d.day_key AS "dayKey",
       d.is_rest_day AS "isRestDay", ${time('d.start_time')} AS "startTime",
       ${time('d.end_time')} AS "endTime", d.crosses_midnight AS "crossesMidnight",
       d.break_minutes AS "breakMinutes", d.break_paid AS "breakPaid",
       ${time('d.break_start')} AS "breakStart", d.expected_minutes AS "expectedMinutes",
       ${time('d.flex_core_start')} AS "flexCoreStart", ${time('d.flex_core_end')} AS "flexCoreEnd"
     FROM work_schedules s LEFT JOIN work_schedule_days d ON d.schedule_id = s.id
     WHERE s.id IN (SELECT schedule_id FROM schedule_assignments WHERE ${ASSIGNMENT_SCOPE})`,
    opts,
  );
  const overrideRows = await sequelize.query<Row>(
    `SELECT employee_id AS "employeeId", ${date('work_date')} AS "workDate",
       is_rest_day AS "isRestDay", ${time('start_time')} AS "startTime",
       ${time('end_time')} AS "endTime", crosses_midnight AS "crossesMidnight",
       break_minutes AS "breakMinutes", break_paid AS "breakPaid",
       ${time('break_start')} AS "breakStart", expected_minutes AS "expectedMinutes"
     FROM schedule_overrides
     WHERE employee_id IN (:ids) AND work_date BETWEEN CAST(:from AS date) AND CAST(:to AS date)`,
    opts,
  );

  const schedules = new Map<string, ResolutionSchedule>();
  for (const r of scheduleRows) {
    const id = r.id as string;
    let s = schedules.get(id);
    if (!s) {
      s = {
        id,
        code: r.code as string,
        shiftType: r.shiftType as ShiftType,
        rotationLengthDays: r.rotationLength as number | null,
        otEligible: r.otEligible as boolean,
        ndEligible: r.ndEligible as boolean,
        days: new Map(),
      };
      schedules.set(id, s);
    }
    if (r.dayKey !== null) s.days.set(r.dayKey as number, toShiftDay(r));
  }
  return {
    schedules,
    assignments,
    employment,
    overrides: overrideRows.map((r) => ({
      employeeId: r.employeeId as string,
      workDate: r.workDate as string,
      day: toShiftDay(r),
    })),
  };
}

function toShiftDay(r: Row): ShiftDay {
  return {
    isRestDay: r.isRestDay as boolean,
    startTime: r.startTime as string | null,
    endTime: r.endTime as string | null,
    crossesMidnight: r.crossesMidnight as boolean,
    breakMinutes: r.breakMinutes as number,
    breakPaid: r.breakPaid as boolean,
    breakStart: r.breakStart as string | null,
    expectedMinutes: r.expectedMinutes as number,
    // Overrides have no core hours.
    flexCoreStart: (r.flexCoreStart as string | null | undefined) ?? null,
    flexCoreEnd: (r.flexCoreEnd as string | null | undefined) ?? null,
  };
}

/**
 * Resolved shifts for many employees over `[from, to]` with a constant number of queries (four,
 * or none for an empty request). Days with no shift are absent from the map.
 */
export async function resolveShifts(
  employeeIds: string[],
  from: string,
  to: string,
  t?: Transaction,
): Promise<Map<string, ShiftInstance>> {
  const ids = [...new Set(employeeIds)];
  if (ids.length === 0 || to < from) return new Map();
  return resolveFromData(await loadResolutionData(ids, from, to, t), ids, from, to);
}

/** The shift of one employee on one date, or null (no assignment and no override). */
export async function resolveShift(
  employeeId: string,
  workDate: string,
  t?: Transaction,
): Promise<ShiftInstance | null> {
  const map = await resolveShifts([employeeId], workDate, workDate, t);
  return map.get(shiftKey(employeeId, workDate)) ?? null;
}
