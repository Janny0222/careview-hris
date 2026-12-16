import type { Express } from 'express';
import { expect } from 'vitest';
import { call, type Actor } from './actors.ts';
import { testSequelize } from './db.ts';
import { insertEmployee, type OrgFixture } from './employees.ts';

/** Synthetic attendance fixtures shared by the attendance API and processing tests. */

let seq = 0;

export const D = '2026-12-01'; // Tuesday

const workday = (dayKey: number, start: string, end: string, breakStart: string) => ({
  dayKey,
  isRestDay: false,
  startTime: start,
  endTime: end,
  breakMinutes: 60,
  breakPaid: false,
  breakStart,
  expectedMinutes: 480,
});
const rest = (dayKey: number) => ({ dayKey, isRestDay: true });

/** Mon-Fri `start`-`end` with a 60 min unpaid break at `breakStart`, weekend off. */
export async function createSchedule(
  app: Express,
  admin: Actor,
  start = '08:00',
  end = '17:00',
  breakStart = '12:00',
): Promise<string> {
  seq += 1;
  const res = await call(app, admin, 'POST', '/api/v1/schedules', {
    code: `AT${seq}-${Date.now() % 100000}`,
    name: `Attendance schedule ${seq}`,
    shiftType: 'FIXED',
    days: [...[1, 2, 3, 4, 5].map((k) => workday(k, start, end, breakStart)), rest(6), rest(7)],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.record.id as string;
}

/** Direct insert (no recompute side effects): the assignment of a schedule to a target. */
export async function assignSchedule(
  targetType: 'EMPLOYEE' | 'DEPARTMENT' | 'BRANCH',
  targetId: string,
  scheduleId: string,
  validFrom = '2026-01-01',
): Promise<void> {
  await testSequelize.query(
    `INSERT INTO schedule_assignments (target_type, target_id, schedule_id, valid_from)
     VALUES (:targetType, :targetId, :scheduleId, :validFrom)`,
    { replacements: { targetType, targetId, scheduleId, validFrom } },
  );
}

/** An employee with employment (branch/department) and a status from `from`. */
export async function hireEmployee(
  fx: OrgFixture,
  no: string,
  opts: { departmentId?: string; branchId?: string; status?: string; from?: string } = {},
): Promise<string> {
  const id = await insertEmployee(fx, no);
  const from = opts.from ?? '2024-01-01';
  await testSequelize.query(
    `INSERT INTO employment_history
       (employee_id, valid_from, branch_id, department_id, position_id, employment_type_id)
     VALUES (:id, :from, :branchId, :departmentId, :positionId, :employmentTypeId)`,
    {
      replacements: {
        id,
        from,
        branchId: opts.branchId ?? fx.branchId,
        departmentId: opts.departmentId ?? fx.departmentId,
        positionId: fx.positionId,
        employmentTypeId: fx.employmentTypeId,
      },
    },
  );
  await testSequelize.query(
    `INSERT INTO employee_status_history (employee_id, valid_from, status)
     VALUES (:id, :from, :status)`,
    { replacements: { id, from, status: opts.status ?? 'ACTIVE' } },
  );
  return id;
}

/** An imported log at Manila wall time `at` (`YYYY-MM-DDTHH:mm[:ss]`). Returns its id. */
export async function insertLog(
  employeeId: string,
  at: string,
  type: 'IN' | 'OUT' | null,
  deviceId: string | null = 'DEV1',
): Promise<string> {
  const [rows] = await testSequelize.query(
    `INSERT INTO raw_attendance_logs (source, employee_id, employee_no_raw, logged_at, log_type, device_id)
     SELECT 'IMPORT', id, employee_no, CAST(:at AS timestamptz), :type, :deviceId
     FROM employees WHERE id = :employeeId
     RETURNING id`,
    { replacements: { employeeId, at: `${at}+08:00`, type, deviceId } },
  );
  return (rows as { id: string }[])[0]!.id;
}

export async function approvePeriod(startDate: string, endDate: string): Promise<string> {
  seq += 1;
  const [rows] = await testSequelize.query(
    `INSERT INTO payroll_periods (code, frequency, start_date, end_date, attendance_status)
     VALUES (:code, 'SEMI_MONTHLY', :startDate, :endDate, 'APPROVED') RETURNING id`,
    { replacements: { code: `AP${seq}`, startDate, endDate } },
  );
  return (rows as { id: string }[])[0]!.id;
}

export interface RecordRow {
  id: string;
  employee_id: string;
  work_date: string;
  worked_min: number;
  regular_min: number;
  late_min: number;
  undertime_min: number;
  break_min: number;
  ot_candidate_min: number;
  nd_min: number;
  nd_ot_min: number;
  rest_day: boolean;
  holiday_ids: string[];
  flags: string[];
  status: string;
  computed_from: { logIds: string[]; inputHash: string; ignored: unknown[]; error?: string };
  payroll_period_id: string | null;
  approved: boolean;
  computed_at: string;
  first_in: string | null;
}

export async function records(employeeId?: string): Promise<RecordRow[]> {
  const [rows] = await testSequelize.query(
    `SELECT r.*, to_char(r.work_date, 'YYYY-MM-DD') AS work_date,
       to_char(r.first_in AT TIME ZONE 'Asia/Manila', 'YYYY-MM-DD"T"HH24:MI:SS') AS first_in,
       r.computed_at::text AS computed_at
     FROM daily_attendance_records r ${employeeId ? 'WHERE r.employee_id = :employeeId' : ''}
     ORDER BY r.employee_id, r.work_date`,
    { replacements: { employeeId } },
  );
  return rows as RecordRow[];
}

export async function recordOn(
  employeeId: string,
  workDate: string,
): Promise<RecordRow | undefined> {
  return (await records(employeeId)).find((r) => r.work_date === workDate);
}

export async function clearAttendance(): Promise<void> {
  await testSequelize.query(
    `TRUNCATE schedule_overrides, schedule_assignments, work_schedule_days, work_schedules,
       payroll_periods, holidays RESTART IDENTITY CASCADE`,
  );
}
