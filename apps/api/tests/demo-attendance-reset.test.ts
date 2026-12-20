import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetDemoAttendance } from '../src/db/seeders/demo-attendance.ts';
import { createUser } from './setup/actors.ts';
import { insertLog } from './setup/attendance.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import { createOrgFixture, insertEmployee, type OrgFixture } from './setup/employees.ts';

/** The demo reset touches only demo employees and demo batches, never other data in the range. */
const DAY = '2026-12-03';
let fx: OrgFixture;

const q = (sql: string, replacements: Record<string, unknown> = {}) =>
  testSequelize.query(sql, { replacements });
async function count(sql: string, replacements: Record<string, unknown> = {}) {
  const [rows] = await q(`SELECT count(*)::int AS n FROM (${sql}) t`, replacements);
  return (rows as { n: number }[])[0]!.n;
}

async function insertFile(userId: string): Promise<string> {
  const [rows] = await q(
    `INSERT INTO files (storage_key, original_name, mime, size_bytes, sha256, scan_status, uploaded_by)
     VALUES (:key, 'f.xlsx', 'application/octet-stream', 1, :sha, 'NOT_REQUIRED', :userId) RETURNING id`,
    { key: randomUUID(), sha: randomUUID().replaceAll('-', '').padEnd(64, '0'), userId },
  );
  return (rows as { id: string }[])[0]!.id;
}

async function insertBatch(userId: string, sha: string): Promise<string> {
  const fileId = await insertFile(userId);
  const [rows] = await q(
    `INSERT INTO attendance_import_batches
       (format, range_start, range_end, file_id, file_sha256, original_name, status, uploaded_by)
     VALUES ('A', '2026-12-01', '2026-12-15', :fileId, :sha, 'x.xlsx', 'COMPLETED', :userId)
     RETURNING id`,
    { fileId, sha, userId },
  );
  return (rows as { id: string }[])[0]!.id;
}

/** A log, a record, a resolution and a correction request for the employee on DAY. */
async function seedDay(employeeId: string, userId: string): Promise<void> {
  await insertLog(employeeId, `${DAY}T08:00:00`, 'IN');
  await q(
    `INSERT INTO daily_attendance_records (employee_id, work_date, status, computed_from)
     VALUES (:employeeId, :day, 'OK', '{}'::jsonb)`,
    { employeeId, day: DAY },
  );
  await q(
    `INSERT INTO attendance_day_resolutions (employee_id, work_date, kind, reason, resolved_by)
     VALUES (:employeeId, :day, 'ACCEPT_AS_IS', 'synthetic test reason', :userId)`,
    { employeeId, day: DAY, userId },
  );
  await q(
    `INSERT INTO attendance_correction_requests
       (employee_id, work_date, current_snapshot, requested, reason, requested_by)
     VALUES (:employeeId, :day, '{}'::jsonb, '{"logs":[],"note":null}'::jsonb,
       'synthetic test correction', :userId)`,
    { employeeId, day: DAY, userId },
  );
}

describe('resetDemoAttendance', () => {
  beforeEach(async () => {
    await resetDb();
    fx = await createOrgFixture();
  });

  it('removes demo data only and leaves everything else in the range alone', async () => {
    const demoUser = await createUser(['PAYROLL_OFFICER'], 'payroll@demo.careview.test');
    await createUser(['SUPER_ADMIN'], 'hr.admin2@demo.careview.test');
    const otherUser = await createUser(['PAYROLL_OFFICER'], 'someone@example.test');
    const demoEmployee = await insertEmployee(fx, 'D0001');
    const otherEmployee = await insertEmployee(fx, 'E7001');
    await q(
      `INSERT INTO payroll_periods (code, frequency, start_date, end_date, attendance_status)
       VALUES ('DEMO-2026-12-A', 'SEMI_MONTHLY', '2026-12-01', '2026-12-15', 'APPROVED'),
              ('OTHER-1', 'MONTHLY', '2026-12-16', '2026-12-31', 'APPROVED')`,
    );

    await seedDay(demoEmployee, demoUser.id);
    await seedDay(otherEmployee, otherUser.id);
    // Batches: a demo one (by uploader) with a log outside the range, and a foreign one that
    // overlaps the range and owns a log of its own.
    const demoBatch = await insertBatch(demoUser.id, 'a'.repeat(64));
    const otherBatch = await insertBatch(otherUser.id, 'b'.repeat(64));
    for (const [batch, at] of [
      [demoBatch, '2026-11-20T08:00:00+08:00'],
      [otherBatch, '2026-11-21T08:00:00+08:00'],
    ] as const) {
      await q(
        `INSERT INTO raw_attendance_logs (source, batch_id, employee_no_raw, logged_at)
         VALUES ('IMPORT', :batch, '0999', CAST(:at AS timestamptz))`,
        { batch, at },
      );
    }
    // An unmatched (NULL employee) log of nobody's batch, inside the range.
    await q(
      `INSERT INTO raw_attendance_logs (source, employee_no_raw, logged_at)
       VALUES ('IMPORT', '0998', CAST('${DAY}T09:00:00+08:00' AS timestamptz))`,
    );

    await resetDemoAttendance(testSequelize);

    const mine = (table: string, col = 'employee_id') =>
      count(`SELECT 1 FROM ${table} WHERE ${col} = :id`, { id: otherEmployee });
    const demo = (table: string) =>
      count(`SELECT 1 FROM ${table} WHERE employee_id = :id`, { id: demoEmployee });

    // Non-demo data survives.
    for (const table of [
      'raw_attendance_logs',
      'daily_attendance_records',
      'attendance_day_resolutions',
      'attendance_correction_requests',
    ]) {
      expect(await mine(table), table).toBe(1);
    }
    expect(
      await count('SELECT 1 FROM attendance_import_batches WHERE id = :id', { id: otherBatch }),
    ).toBe(1);
    expect(
      await count('SELECT 1 FROM raw_attendance_logs WHERE batch_id = :id', { id: otherBatch }),
    ).toBe(1);
    expect(await count("SELECT 1 FROM raw_attendance_logs WHERE employee_no_raw = '0998'")).toBe(1);
    expect(
      await count(
        "SELECT 1 FROM payroll_periods WHERE code = 'OTHER-1' AND attendance_status = 'APPROVED'",
      ),
    ).toBe(1);

    // Demo data is gone and the demo period is open again.
    for (const table of ['daily_attendance_records', 'attendance_day_resolutions']) {
      expect(await demo(table), table).toBe(0);
    }
    expect(
      await count('SELECT 1 FROM raw_attendance_logs WHERE employee_id = :id', {
        id: demoEmployee,
      }),
    ).toBe(0);
    expect(
      await count('SELECT 1 FROM attendance_import_batches WHERE id = :id', { id: demoBatch }),
    ).toBe(0);
    expect(
      await count('SELECT 1 FROM raw_attendance_logs WHERE batch_id = :id', { id: demoBatch }),
    ).toBe(0);
    expect(
      await count(
        "SELECT 1 FROM payroll_periods WHERE code = 'DEMO-2026-12-A' AND attendance_status = 'OPEN'",
      ),
    ).toBe(1);
    // The demo reset files exactly one fresh pending request for D0002 only when D0002 exists.
    expect(await demo('attendance_correction_requests')).toBe(0);
  });
});
