import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createScheduleSchema } from '@careview/validation';
import { QueryTypes } from 'sequelize';
import {
  DTR_FIXTURE_ASSIGNMENT_VALID_FROM,
  DTR_FIXTURE_EMPLOYEES,
  DTR_FIXTURE_RANGE,
  DTR_FIXTURE_SCHEDULES,
} from '../../../tests/fixtures/dtr-contract.ts';
import type { RequestMeta } from '../../modules/auth/auth.service.ts';
import { holidaysService } from '../../modules/holidays/holidays.service.ts';
import { periodsService } from '../../modules/payroll-periods/periods.service.ts';
import { schedulesService } from '../../modules/schedules/schedules.service.ts';
import { sequelize } from '../sequelize.ts';
import { env } from '../../config/env.ts';

/**
 * Synthetic attendance demo data (Phase 4): the fixture contract's two FIXED schedules, a
 * rotating 4-on-2-off schedule, their assignments, a few "DEMO" company holidays and one OPEN
 * payroll period over the DTR fixture's range. Everything is fictional. Writes go through the
 * (audited) services and anything that already exists is left alone, so the seed is idempotent.
 * `resetDemoAttendance` below puts the demo attendance state back to "nothing imported yet".
 */

const META: RequestMeta = { ip: '127.0.0.1', userAgent: 'demo-seed', correlationId: 'demo-seed' };

export const DEMO_PERIOD_CODE = 'DEMO-2026-12-A';
export const ROTATING_SCHEDULE_CODE = 'DEMO-ROTATING-4-2';
/** The rotation starts on the first day of the DTR range, so days 1-4 work and 5-6 rest. */
const ROTATION_ANCHOR = DTR_FIXTURE_RANGE.start;

/**
 * Company holidays outside the DTR fixture range, so the fixture's flags are not affected. A
 * COMPANY holiday needs no proclamation reference (nothing here claims a statutory holiday).
 */
const DEMO_HOLIDAYS = [
  { date: '2026-12-24', name: 'DEMO company holiday (Christmas Eve)' },
  { date: '2026-12-31', name: 'DEMO company holiday (year end)' },
] as const;

/** D0001-D0012: day shift, rotating, then overnight, four employees each. */
function demoScheduleFor(employeeNo: string): string {
  const n = Number(employeeNo.slice(1));
  if (n <= 6) return DTR_FIXTURE_SCHEDULES.DAY.code;
  if (n <= 9) return ROTATING_SCHEDULE_CODE;
  return DTR_FIXTURE_SCHEDULES.NIGHT.code;
}

function fixedDays(s: (typeof DTR_FIXTURE_SCHEDULES)[keyof typeof DTR_FIXTURE_SCHEDULES]) {
  return [1, 2, 3, 4, 5, 6, 7].map((dayKey) =>
    (s.workdays as readonly number[]).includes(dayKey)
      ? {
          dayKey,
          isRestDay: false,
          startTime: s.startTime,
          endTime: s.endTime,
          breakStart: s.breakStart,
          breakMinutes: s.breakMinutes,
          breakPaid: s.breakPaid,
          expectedMinutes: s.expectedMinutes,
        }
      : { dayKey, isRestDay: true },
  );
}

const scheduleInputs = () =>
  [
    ...Object.values(DTR_FIXTURE_SCHEDULES).map((s) =>
      createScheduleSchema.parse({
        code: s.code,
        name: s.name,
        shiftType: s.shiftType,
        days: fixedDays(s),
      }),
    ),
    createScheduleSchema.parse({
      code: ROTATING_SCHEDULE_CODE,
      name: 'Demo rotating shift (4 on, 2 off)',
      shiftType: 'ROTATING',
      rotationLengthDays: 6,
      days: [1, 2, 3, 4, 5, 6].map((dayKey) =>
        dayKey <= 4
          ? {
              dayKey,
              isRestDay: false,
              startTime: '08:00',
              endTime: '17:00',
              breakStart: '12:00',
              breakMinutes: 60,
              breakPaid: false,
              expectedMinutes: 480,
            }
          : { dayKey, isRestDay: true },
      ),
    }),
  ] as const;

async function scalar<T>(sql: string, replacements: Record<string, unknown>): Promise<T | null> {
  const rows = await sequelize.query<{ v: T }>(sql, { replacements, type: QueryTypes.SELECT });
  return rows[0]?.v ?? null;
}

async function seedSchedules(actorId: string): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const input of scheduleInputs()) {
    const existing = await scalar<string>('SELECT id AS v FROM work_schedules WHERE code = :code', {
      code: input.code,
    });
    ids[input.code] = existing ?? (await schedulesService.createSchedule(input, actorId, META)).id;
  }
  return ids;
}

async function seedAssignments(
  actorId: string,
  scheduleIds: Record<string, string>,
  employeeIds: Record<string, string>,
): Promise<number> {
  const wanted: { employeeNo: string; schedule: string }[] = [
    ...DTR_FIXTURE_EMPLOYEES.map((e) => ({ employeeNo: e.employeeNo, schedule: e.schedule })),
    ...Object.keys(employeeIds)
      .filter((no) => /^D\d{4}$/.test(no))
      .map((employeeNo) => ({ employeeNo, schedule: demoScheduleFor(employeeNo) })),
  ];
  let created = 0;
  for (const { employeeNo, schedule } of wanted) {
    const employeeId = employeeIds[employeeNo];
    if (!employeeId) throw new Error(`demo employee ${employeeNo} is missing`);
    const has = await scalar<string>(
      `SELECT id AS v FROM schedule_assignments
       WHERE target_type = 'EMPLOYEE' AND target_id = :employeeId LIMIT 1`,
      { employeeId },
    );
    if (has) continue;
    await schedulesService.createAssignment(
      {
        targetType: 'EMPLOYEE',
        targetId: employeeId,
        scheduleId: scheduleIds[schedule]!,
        validFrom: DTR_FIXTURE_ASSIGNMENT_VALID_FROM,
        ...(schedule === ROTATING_SCHEDULE_CODE ? { rotationAnchorDate: ROTATION_ANCHOR } : {}),
      },
      actorId,
      META,
    );
    created += 1;
  }
  return created;
}

async function seedHolidays(actorId: string): Promise<void> {
  for (const h of DEMO_HOLIDAYS) {
    const has = await scalar<string>(
      'SELECT id AS v FROM holidays WHERE date = :date AND name = :name',
      {
        date: h.date,
        name: h.name,
      },
    );
    if (has) continue;
    await holidaysService.create(
      { date: h.date, name: h.name, holidayType: 'COMPANY' },
      actorId,
      META,
    );
  }
}

async function seedPeriod(actorId: string): Promise<void> {
  const has = await scalar<string>('SELECT id AS v FROM payroll_periods WHERE code = :code', {
    code: DEMO_PERIOD_CODE,
  });
  if (has) return;
  await periodsService.create(
    {
      code: DEMO_PERIOD_CODE,
      frequency: 'SEMI_MONTHLY',
      startDate: DTR_FIXTURE_RANGE.start,
      endDate: DTR_FIXTURE_RANGE.end,
      payDate: '2026-12-20',
    },
    actorId,
    META,
  );
}

export interface DemoAttendanceResult {
  schedules: number;
  assignments: number;
}

/**
 * Seeds the schedules, their assignments (0901-0905 per the DTR fixture contract with 0905 on the
 * overnight schedule, 0906 on the day schedule, D0001-D0012 across the three), the DEMO holidays
 * and the OPEN period 2026-12-01..15. An ACTIVE attendance policy covering the period is the
 * migration's seeded v1.
 */
export async function seedDemoAttendance(
  actorId: string,
  employeeIds: Record<string, string>,
): Promise<DemoAttendanceResult> {
  const schedules = await seedSchedules(actorId);
  const assignments = await seedAssignments(actorId, schedules, employeeIds);
  await seedHolidays(actorId);
  await seedPeriod(actorId);
  return { schedules: Object.keys(schedules).length, assignments };
}

// ---------------------------------------------------------------------------------------------
// Reset (dev/test only)
// ---------------------------------------------------------------------------------------------

/** A request from another employee, so the e2e IDOR journey has a request that is not theirs. */
export const OTHER_EMPLOYEE_CORRECTION = {
  employeeNo: 'D0002',
  workDate: '2026-12-03',
  filedBy: 'hr.admin2@demo.careview.test',
} as const;

/** The employees the demo seed owns: D0001-D0012 and the DTR fixture contract's 0901-0906. */
export function demoEmployeeNos(): string[] {
  const d = Array.from({ length: 12 }, (_, i) => `D${String(i + 1).padStart(4, '0')}`);
  return [...d, ...DTR_FIXTURE_EMPLOYEES.map((e) => e.employeeNo)];
}

/** sha256 of the e2e Format A file: one of the two markers of a demo batch. */
function e2eFixtureSha(): string {
  try {
    const file = path.resolve(
      import.meta.dirname,
      '../../../../../e2e/fixtures/dtr-format-a-e2e.xlsx',
    );
    return createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/**
 * Puts the demo attendance state back to "nothing imported", for the demo data only: the logs
 * (insert-only: the guard trigger is disabled inside the transaction), voids, resolutions,
 * records, adjustments and correction requests of the demo employees (D0001-D0012, 0901-0906) in
 * the demo range; the demo import batches (the e2e fixture file, or uploaded by a
 * `@demo.careview.test` user) with all of their logs; and the DEMO period's approval. Other
 * employees, other batches and other periods are never touched. Then it adds one PENDING
 * correction request for another demo employee. `migrator` is the owner connection. Refuses
 * production. Deletions here are not audited: this is test/demo plumbing only.
 */
export async function resetDemoAttendance(migrator: typeof sequelize): Promise<void> {
  if (process.env.NODE_ENV === 'production' || env.NODE_ENV === 'production') {
    throw new Error('Refusing to reset demo attendance when NODE_ENV=production');
  }
  const { start, end } = DTR_FIXTURE_RANGE;
  const demoBatches = `SELECT b.id FROM attendance_import_batches b
    LEFT JOIN users u ON u.id = b.uploaded_by
    WHERE b.file_sha256 = :sha OR u.email LIKE '%@demo.careview.test'`;
  const demoEmployees = 'SELECT id FROM employees WHERE employee_no IN (:nos)';
  // Manila wall-clock window: one day before the range (overnight shifts) to one day after.
  const logs = `((employee_id IN (${demoEmployees})
      AND logged_at >= (CAST(:start AS date) - 1)::timestamp AT TIME ZONE 'Asia/Manila'
      AND logged_at < (CAST(:end AS date) + 2)::timestamp AT TIME ZONE 'Asia/Manila')
    OR batch_id IN (${demoBatches}))`;
  const mine = `employee_id IN (${demoEmployees}) AND work_date BETWEEN :start AND :end`;
  await migrator.transaction(async (transaction) => {
    const run = (sql: string, replacements: Record<string, unknown> = {}) =>
      migrator.query(sql, {
        replacements: { start, end, nos: demoEmployeeNos(), sha: e2eFixtureSha(), ...replacements },
        transaction,
      });
    await run('ALTER TABLE raw_attendance_logs DISABLE TRIGGER raw_attendance_logs_insert_only');
    await run(`DELETE FROM attendance_log_voids WHERE log_id IN
      (SELECT id FROM raw_attendance_logs WHERE ${logs})`);
    await run(`DELETE FROM raw_attendance_logs WHERE ${logs}`);
    await run('ALTER TABLE raw_attendance_logs ENABLE TRIGGER raw_attendance_logs_insert_only');
    await run(`DELETE FROM attendance_correction_requests WHERE ${mine}`);
    await run(`DELETE FROM attendance_import_batches WHERE id IN (${demoBatches})`);
    for (const table of [
      'attendance_adjustments',
      'attendance_day_resolutions',
      'attendance_declared_breaks',
      'daily_attendance_records',
    ]) {
      await run(`DELETE FROM ${table} WHERE ${mine}`);
    }
    await run(
      `UPDATE payroll_periods SET attendance_status = 'OPEN', approved_by = NULL,
         approved_at = NULL, updated_at = now() WHERE code = :code`,
      { code: DEMO_PERIOD_CODE },
    );
    await run(
      `INSERT INTO attendance_correction_requests
         (employee_id, work_date, current_snapshot, requested, reason, requested_by)
       SELECT e.id, :workDate, CAST(:snapshot AS jsonb), CAST(:requested AS jsonb),
         'Synthetic request for the e2e access-control journey', u.id
       FROM employees e, users u WHERE e.employee_no = :employeeNo AND u.email = :filedBy`,
      {
        workDate: OTHER_EMPLOYEE_CORRECTION.workDate,
        employeeNo: OTHER_EMPLOYEE_CORRECTION.employeeNo,
        filedBy: OTHER_EMPLOYEE_CORRECTION.filedBy,
        snapshot: JSON.stringify({ record: null, logs: [] }),
        requested: JSON.stringify({
          logs: [
            { at: `${OTHER_EMPLOYEE_CORRECTION.workDate}T08:00:00`, type: 'IN' },
            { at: `${OTHER_EMPLOYEE_CORRECTION.workDate}T17:00:00`, type: 'OUT' },
          ],
          note: null,
        }),
      },
    );
  });
}
