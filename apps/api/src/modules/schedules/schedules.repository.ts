import type { ScheduleTargetType, ShiftType } from '@careview/shared';
import type { ScheduleDayInput } from '@careview/validation';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import type {
  ScheduleAssignmentDto,
  ScheduleDayDto,
  ScheduleDto,
  ScheduleOverrideDto,
} from './schedules.models.ts';

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});
const time = (col: string) => `to_char(${col}, 'HH24:MI')`;
const date = (col: string) => `to_char(${col}, 'YYYY-MM-DD')`;

/** Day-shape columns of `work_schedule_days` / `schedule_overrides` (alias-free). */
const DAY_SELECT = `is_rest_day AS "isRestDay", ${time('start_time')} AS "startTime",
  ${time('end_time')} AS "endTime", crosses_midnight AS "crossesMidnight",
  break_minutes AS "breakMinutes", break_paid AS "breakPaid",
  ${time('break_start')} AS "breakStart", expected_minutes AS "expectedMinutes"`;

const SCHEDULE_SELECT = `id, code, name, shift_type AS "shiftType",
  rotation_length_days AS "rotationLengthDays", ot_eligible AS "otEligible",
  nd_eligible AS "ndEligible", active, version`;

const DAY_ROW_SELECT = `day_key AS "dayKey", ${DAY_SELECT},
  ${time('flex_core_start')} AS "flexCoreStart", ${time('flex_core_end')} AS "flexCoreEnd"`;

const ASSIGNMENT_SELECT = `a.id, a.target_type AS "targetType", a.target_id AS "targetId",
  a.schedule_id AS "scheduleId", s.code AS "scheduleCode", ${date('a.valid_from')} AS "validFrom",
  ${date('a.valid_to')} AS "validTo", ${date('a.rotation_anchor_date')} AS "rotationAnchorDate",
  a.version`;

const OVERRIDE_SELECT = `id, employee_id AS "employeeId", ${date('work_date')} AS "workDate",
  ${DAY_SELECT}, reason`;

/** Value of a day input as the stored columns (rest days store the neutral values). */
function dayValues(d: {
  isRestDay: boolean;
  startTime?: string | null | undefined;
  endTime?: string | null | undefined;
  breakMinutes?: number | undefined;
  breakPaid?: boolean | undefined;
  breakStart?: string | null | undefined;
  expectedMinutes?: number | undefined;
}) {
  const rest = d.isRestDay;
  const startTime = rest ? null : (d.startTime ?? null);
  const endTime = rest ? null : (d.endTime ?? null);
  return {
    isRestDay: rest,
    startTime,
    endTime,
    // The end is on D+1 exactly when it is not after the start (zero-padded HH:mm compares).
    crossesMidnight: !rest && startTime !== null && endTime !== null && endTime <= startTime,
    breakMinutes: rest ? 0 : (d.breakMinutes ?? 0),
    breakPaid: rest ? false : (d.breakPaid ?? false),
    breakStart: rest ? null : (d.breakStart ?? null),
    expectedMinutes: rest ? 0 : (d.expectedMinutes ?? 0),
  };
}

export interface ScheduleHeaderFields {
  code: string;
  name: string;
  shiftType: ShiftType;
  rotationLengthDays: number | null;
  otEligible: boolean;
  ndEligible: boolean;
}

export interface AssignmentFields {
  targetType: ScheduleTargetType;
  targetId: string;
  scheduleId: string;
  validFrom: string;
  validTo: string | null;
  rotationAnchorDate: string | null;
}

export interface OverrideFields {
  employeeId: string;
  workDate: string;
  reason: string;
  day: Parameters<typeof dayValues>[0];
}

export const schedulesRepository = {
  // ---- schedules -------------------------------------------------------------------------

  async listSchedules(active: boolean | undefined): Promise<ScheduleDto[]> {
    return sequelize.query<ScheduleDto>(
      `SELECT ${SCHEDULE_SELECT} FROM work_schedules
       ${active === undefined ? '' : 'WHERE active = :active'} ORDER BY code`,
      { replacements: { active }, type: QueryTypes.SELECT },
    );
  },

  /** The schedule with its days; `lock` takes a row lock for the rest of the transaction. */
  async getSchedule(id: string, t?: Transaction, lock = false): Promise<ScheduleDto | null> {
    const rows = await sequelize.query<ScheduleDto>(
      `SELECT ${SCHEDULE_SELECT} FROM work_schedules WHERE id = :id ${lock ? 'FOR UPDATE' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    const schedule = rows[0];
    if (!schedule) return null;
    const days = await sequelize.query<ScheduleDayDto>(
      `SELECT ${DAY_ROW_SELECT} FROM work_schedule_days WHERE schedule_id = :id ORDER BY day_key`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return { ...schedule, days };
  },

  async insertSchedule(
    values: ScheduleHeaderFields,
    actorId: string,
    t: Transaction,
  ): Promise<string> {
    const rows = await sequelize.query<{ id: string }>(
      `INSERT INTO work_schedules
         (code, name, shift_type, rotation_length_days, ot_eligible, nd_eligible,
          created_by, updated_by)
       VALUES (:code, :name, :shiftType, :rotationLengthDays, :otEligible, :ndEligible,
          :actorId, :actorId)
       RETURNING id`,
      { replacements: { ...values, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!.id;
  },

  /** Replaces the whole day set. */
  async replaceDays(scheduleId: string, days: ScheduleDayInput[], t: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM work_schedule_days WHERE schedule_id = :scheduleId', {
      replacements: { scheduleId },
      transaction: t,
    });
    for (const d of days) {
      const v = dayValues(d);
      await sequelize.query(
        `INSERT INTO work_schedule_days
           (schedule_id, day_key, is_rest_day, start_time, end_time, crosses_midnight,
            break_minutes, break_paid, break_start, expected_minutes,
            flex_core_start, flex_core_end)
         VALUES (:scheduleId, :dayKey, :isRestDay, :startTime, :endTime, :crossesMidnight,
            :breakMinutes, :breakPaid, :breakStart, :expectedMinutes,
            :flexCoreStart, :flexCoreEnd)`,
        {
          replacements: {
            scheduleId,
            dayKey: d.dayKey,
            ...v,
            flexCoreStart: v.isRestDay ? null : (d.flexCoreStart ?? null),
            flexCoreEnd: v.isRestDay ? null : (d.flexCoreEnd ?? null),
          },
          transaction: t,
        },
      );
    }
  },

  /** Conditional update (version check): false when the stored version is not `version`. */
  async updateSchedule(
    id: string,
    version: number,
    changes: { name?: string; otEligible?: boolean; ndEligible?: boolean; active?: boolean },
    actorId: string,
    t: Transaction,
  ): Promise<boolean> {
    const cols = {
      name: 'name',
      otEligible: 'ot_eligible',
      ndEligible: 'nd_eligible',
      active: 'active',
    };
    const sets: string[] = [];
    const replacements: Record<string, unknown> = { id, version, actorId };
    for (const [key, col] of Object.entries(cols)) {
      const value = changes[key as keyof typeof changes];
      if (value === undefined) continue;
      sets.push(`${col} = :${key}`);
      replacements[key] = value;
    }
    const rows = await sequelize.query<{ id: string }>(
      `UPDATE work_schedules SET ${sets.join(', ')}${sets.length ? ',' : ''}
         version = version + 1, updated_at = now(), updated_by = :actorId
       WHERE id = :id AND version = :version RETURNING id`,
      { replacements, type: QueryTypes.SELECT, transaction: t },
    );
    return rows.length > 0;
  },

  /** The date span covered by assignments of a schedule (`to` null when any is open-ended). */
  async assignmentSpan(
    scheduleId: string,
    t: Transaction,
  ): Promise<{ from: string; to: string | null } | null> {
    const rows = await sequelize.query<{ from: string | null; to: string | null; open: boolean }>(
      `SELECT ${date('min(valid_from)')} AS "from", ${date('max(valid_to)')} AS "to",
              coalesce(bool_or(valid_to IS NULL), false) AS open
       FROM schedule_assignments WHERE schedule_id = :scheduleId`,
      { replacements: { scheduleId }, type: QueryTypes.SELECT, transaction: t },
    );
    const r = rows[0];
    if (!r?.from) return null;
    return { from: r.from, to: r.open ? null : r.to };
  },

  // ---- assignments -----------------------------------------------------------------------

  async listAssignments(f: {
    targetType?: string;
    targetId?: string;
    scheduleId?: string;
    from?: string;
    to?: string;
  }): Promise<ScheduleAssignmentDto[]> {
    const where: string[] = [];
    if (f.targetType) where.push('a.target_type = :targetType');
    if (f.targetId) where.push('a.target_id = :targetId');
    if (f.scheduleId) where.push('a.schedule_id = :scheduleId');
    if (f.from) where.push('(a.valid_to IS NULL OR a.valid_to >= CAST(:from AS date))');
    if (f.to) where.push('a.valid_from <= CAST(:to AS date)');
    return sequelize.query<ScheduleAssignmentDto>(
      `SELECT ${ASSIGNMENT_SELECT} FROM schedule_assignments a
       JOIN work_schedules s ON s.id = a.schedule_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY a.valid_from, a.id`,
      { replacements: f, type: QueryTypes.SELECT },
    );
  },

  async getAssignment(
    id: string,
    t?: Transaction,
    lock = false,
  ): Promise<ScheduleAssignmentDto | null> {
    const rows = await sequelize.query<ScheduleAssignmentDto>(
      `SELECT ${ASSIGNMENT_SELECT} FROM schedule_assignments a
       JOIN work_schedules s ON s.id = a.schedule_id WHERE a.id = :id
       ${lock ? 'FOR UPDATE OF a' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  async insertAssignment(v: AssignmentFields, actorId: string, t: Transaction): Promise<string> {
    const rows = await sequelize.query<{ id: string }>(
      `INSERT INTO schedule_assignments
         (target_type, target_id, schedule_id, valid_from, valid_to, rotation_anchor_date,
          created_by, updated_by)
       VALUES (:targetType, :targetId, :scheduleId, :validFrom, :validTo, :rotationAnchorDate,
          :actorId, :actorId)
       RETURNING id`,
      { replacements: { ...v, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows[0]!.id;
  },

  /** Conditional update (version check): false when the stored version is not `version`. */
  async updateAssignment(
    id: string,
    version: number,
    v: Omit<AssignmentFields, 'targetType' | 'targetId'>,
    actorId: string,
    t: Transaction,
  ): Promise<boolean> {
    const rows = await sequelize.query<{ id: string }>(
      `UPDATE schedule_assignments
         SET schedule_id = :scheduleId, valid_from = :validFrom, valid_to = :validTo,
             rotation_anchor_date = :rotationAnchorDate, version = version + 1,
             updated_at = now(), updated_by = :actorId
       WHERE id = :id AND version = :version RETURNING id`,
      { replacements: { ...v, id, version, actorId }, type: QueryTypes.SELECT, transaction: t },
    );
    return rows.length > 0;
  },

  async deleteAssignment(id: string, t: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM schedule_assignments WHERE id = :id', {
      replacements: { id },
      transaction: t,
    });
  },

  /** Whether the employee, department or branch exists and whether it is archived. */
  async targetState(
    type: ScheduleTargetType,
    id: string,
    t?: Transaction,
  ): Promise<{ archived: boolean } | null> {
    const table = { EMPLOYEE: 'employees', DEPARTMENT: 'departments', BRANCH: 'branches' }[type];
    const rows = await sequelize.query<{ archived: boolean }>(
      `SELECT archived_at IS NOT NULL AS archived FROM ${table} WHERE id = :id`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  // ---- overrides -------------------------------------------------------------------------

  async listOverrides(f: {
    employeeId?: string;
    from?: string;
    to?: string;
  }): Promise<ScheduleOverrideDto[]> {
    const where: string[] = [];
    if (f.employeeId) where.push('employee_id = :employeeId');
    if (f.from) where.push('work_date >= CAST(:from AS date)');
    if (f.to) where.push('work_date <= CAST(:to AS date)');
    return sequelize.query<ScheduleOverrideDto>(
      `SELECT ${OVERRIDE_SELECT} FROM schedule_overrides
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY work_date, employee_id`,
      { replacements: f, type: QueryTypes.SELECT },
    );
  },

  async getOverride(
    id: string,
    t?: Transaction,
    lock = false,
  ): Promise<ScheduleOverrideDto | null> {
    const rows = await sequelize.query<ScheduleOverrideDto>(
      `SELECT ${OVERRIDE_SELECT} FROM schedule_overrides WHERE id = :id ${lock ? 'FOR UPDATE' : ''}`,
      { replacements: { id }, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows[0] ?? null;
  },

  async insertOverride(v: OverrideFields, actorId: string, t: Transaction): Promise<string> {
    const d = dayValues(v.day);
    const rows = await sequelize.query<{ id: string }>(
      `INSERT INTO schedule_overrides
         (employee_id, work_date, is_rest_day, start_time, end_time, crosses_midnight,
          break_minutes, break_paid, break_start, expected_minutes, reason, created_by, updated_by)
       VALUES (:employeeId, :workDate, :isRestDay, :startTime, :endTime, :crossesMidnight,
          :breakMinutes, :breakPaid, :breakStart, :expectedMinutes, :reason, :actorId, :actorId)
       RETURNING id`,
      {
        replacements: {
          employeeId: v.employeeId,
          workDate: v.workDate,
          reason: v.reason,
          ...d,
          actorId,
        },
        type: QueryTypes.SELECT,
        transaction: t,
      },
    );
    return rows[0]!.id;
  },

  async deleteOverride(id: string, t: Transaction): Promise<void> {
    await sequelize.query('DELETE FROM schedule_overrides WHERE id = :id', {
      replacements: { id },
      transaction: t,
    });
  },
};
export type SchedulesRepository = typeof schedulesRepository;
