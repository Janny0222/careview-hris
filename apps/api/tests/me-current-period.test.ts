import type { Express } from 'express';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { todayInManila } from '../src/utils/dates.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

let app: Express;
let employee: Actor;
let seq = 0;

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

async function insertPeriod(
  start: string,
  end: string,
  status = 'OPEN',
  frequency = 'WEEKLY',
): Promise<string> {
  seq += 1;
  const [rows] = await testSequelize.query(
    `INSERT INTO payroll_periods (code, frequency, start_date, end_date, pay_date, attendance_status)
     VALUES (:code, :frequency, :start, :end, :end, :status) RETURNING id`,
    { replacements: { code: `CP${seq}`, frequency, start, end, status } },
  );
  return (rows as { id: string }[])[0]!.id;
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  employee = await actorWith(['EMPLOYEE']);
});

beforeEach(async () => {
  await testSequelize.query('TRUNCATE payroll_periods RESTART IDENTITY CASCADE');
});

describe('GET /me/attendance/current-period', () => {
  const today = todayInManila();

  it('returns the period covering today, with only id, dates and status (any frequency, any status)', async () => {
    const id = await insertPeriod(shift(today, -3), shift(today, 3), 'APPROVED', 'WEEKLY');
    await insertPeriod(shift(today, -30), shift(today, -4));
    const res = await call(app, employee, 'GET', '/api/v1/me/attendance/current-period');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      period: {
        id,
        startDate: shift(today, -3),
        endDate: shift(today, 3),
        status: 'APPROVED',
      },
    });
  });

  it('includes a period that starts or ends today', async () => {
    const id = await insertPeriod(today, today);
    const res = await call(app, employee, 'GET', '/api/v1/me/attendance/current-period');
    expect(res.body.period.id).toBe(id);
  });

  it('answers { period: null } when no period covers today', async () => {
    await insertPeriod(shift(today, -30), shift(today, -1));
    await insertPeriod(shift(today, 1), shift(today, 14));
    const res = await call(app, employee, 'GET', '/api/v1/me/attendance/current-period');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ period: null });
  });

  it('needs self:attendance', async () => {
    const none = await actorWith([]);
    expect((await call(app, none, 'GET', '/api/v1/me/attendance/current-period')).status).toBe(403);
  });
});
