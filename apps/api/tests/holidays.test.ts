import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.ts';
import { attendanceRecompute } from '../src/modules/attendance/recompute.ts';
import { holidaysService } from '../src/modules/holidays/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';
import {
  clearEmployees,
  createOrgFixture,
  insertEmployee,
  type OrgFixture,
} from './setup/employees.ts';

let app: Express;
let admin: Actor;
let fx: OrgFixture;

const regular = (over: Record<string, unknown> = {}) => ({
  date: '2026-12-25',
  name: 'DEMO Christmas Day',
  holidayType: 'REGULAR',
  sourceReference: 'DEMO Proclamation No. 1',
  ...over,
});
const post = (body: object, actor = admin) => call(app, actor, 'POST', '/api/v1/holidays', body);

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

async function employmentFor(
  employeeId: string,
  branchId: string,
  validFrom: string,
  validTo: string | null = null,
): Promise<void> {
  await testSequelize.query(
    `INSERT INTO employment_history
       (employee_id, valid_from, valid_to, branch_id, department_id, position_id,
        employment_type_id)
     VALUES (:employeeId, :validFrom, :validTo, :branchId, :departmentId, :positionId,
        :employmentTypeId)`,
    {
      replacements: {
        employeeId,
        validFrom,
        validTo,
        branchId,
        departmentId: fx.departmentId,
        positionId: fx.positionId,
        employmentTypeId: fx.employmentTypeId,
      },
    },
  );
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
  fx = await createOrgFixture();
});

beforeEach(async () => {
  await testSequelize.query(
    'TRUNCATE holidays, payroll_periods, daily_attendance_records RESTART IDENTITY',
  );
  await clearEmployees();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await testSequelize.close();
});

describe('holiday rules', () => {
  it('seeds no holidays', async () => {
    const [rows] = await testSequelize.query('SELECT count(*)::int AS n FROM holidays');
    expect((rows as { n: number }[])[0]!.n).toBe(0);
  });

  it('LOCAL needs a branch and only LOCAL has one', async () => {
    const noBranch = await post({ date: '2026-06-24', name: 'DEMO Fiesta', holidayType: 'LOCAL' });
    expect(noBranch.status).toBe(400);
    expect(noBranch.body.error.code).toBe('VALIDATION_FAILED');

    const nationalWithBranch = await post(regular({ branchId: fx.branchId }));
    expect(nationalWithBranch.status).toBe(400);

    const ok = await post({
      date: '2026-06-24',
      name: 'DEMO Fiesta',
      holidayType: 'LOCAL',
      branchId: fx.branchId,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.record).toMatchObject({ holidayType: 'LOCAL', branchId: fx.branchId });
  });

  it('the database enforces the same rules', async () => {
    await expect(
      testSequelize.query(
        `INSERT INTO holidays ("date", name, holiday_type) VALUES ('2026-06-24', 'X', 'LOCAL')`,
      ),
    ).rejects.toThrow();
    await expect(
      testSequelize.query(
        `INSERT INTO holidays ("date", name, holiday_type) VALUES ('2026-06-24', 'X', 'REGULAR')`,
      ),
    ).rejects.toThrow();
  });

  it('regular and special holidays need a source reference; company ones do not', async () => {
    expect((await post(regular({ sourceReference: undefined }))).status).toBe(400);
    expect(
      (await post(regular({ holidayType: 'SPECIAL_WORKING', sourceReference: ' ' }))).status,
    ).toBe(400);
    const company = await post({
      date: '2026-03-01',
      name: 'DEMO Founders Day',
      holidayType: 'COMPANY',
    });
    expect(company.status, JSON.stringify(company.body)).toBe(201);
    expect(company.body.record.sourceReference).toBeNull();
  });

  it('allows a double regular holiday (two names, one date) and rejects a duplicate', async () => {
    const a = await post(regular({ date: '2026-04-09', name: 'DEMO Day of Valor' }));
    const b = await post(regular({ date: '2026-04-09', name: 'DEMO Maundy Thursday' }));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const dup = await post(regular({ date: '2026-04-09', name: 'DEMO Day of Valor' }));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');
    const list = await call(app, admin, 'GET', '/api/v1/holidays?year=2026');
    expect(list.body.data).toHaveLength(2);
  });

  it('updates (version checked), moves, deletes, and audits each write', async () => {
    const created = (await post(regular())).body.record;
    expect(created.version).toBe(1);

    const moved = await call(app, admin, 'PATCH', `/api/v1/holidays/${created.id}`, {
      date: '2026-12-24',
      version: 1,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.record).toMatchObject({ date: '2026-12-24', version: 2 });

    const stale = await call(app, admin, 'PATCH', `/api/v1/holidays/${created.id}`, {
      name: 'DEMO Renamed',
      version: 1,
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    // Dropping the reference from a regular holiday is refused.
    const noSource = await call(app, admin, 'PATCH', `/api/v1/holidays/${created.id}`, {
      sourceReference: null,
      version: 2,
    });
    expect(noSource.status).toBe(400);

    const del = await call(app, admin, 'DELETE', `/api/v1/holidays/${created.id}`);
    expect(del.status).toBe(204);
    expect((await call(app, admin, 'DELETE', `/api/v1/holidays/${created.id}`)).status).toBe(404);

    expect(await auditRows('holiday.created')).toHaveLength(1);
    expect(await auditRows('holiday.updated')).toHaveLength(1);
    expect(await auditRows('holiday.deleted')).toHaveLength(1);
  });

  it('filters the list by branch, type and date range', async () => {
    await post(regular());
    await post({ date: '2026-06-24', name: 'DEMO A', holidayType: 'LOCAL', branchId: fx.branchId });
    await post({
      date: '2026-06-25',
      name: 'DEMO B',
      holidayType: 'LOCAL',
      branchId: fx.otherBranchId,
    });
    const names = async (qs: string) =>
      (
        (await call(app, admin, 'GET', `/api/v1/holidays?${qs}`)).body.data as { name: string }[]
      ).map((h) => h.name);
    expect(await names(`branchId=${fx.branchId}`)).toEqual(['DEMO A', 'DEMO Christmas Day']);
    expect(await names('holidayType=LOCAL')).toEqual(['DEMO A', 'DEMO B']);
    expect(await names('from=2026-06-25&to=2026-12-01')).toEqual(['DEMO B']);
    expect(
      (await call(app, admin, 'GET', '/api/v1/holidays?year=2026&from=2026-01-01')).status,
    ).toBe(400);
  });
});

describe('recompute and the service', () => {
  it('national holidays recompute everyone; local ones their branch; moves recompute both dates', async () => {
    const spy = vi.spyOn(attendanceRecompute, 'enqueueForWindow');
    const national = (await post(regular())).body.record;
    expect(spy).toHaveBeenLastCalledWith(
      { from: '2026-12-25', to: '2026-12-25', allEmployees: true, reason: 'holiday.created' },
      expect.anything(),
    );

    await post({
      date: '2026-06-24',
      name: 'DEMO Fiesta',
      holidayType: 'LOCAL',
      branchId: fx.branchId,
    });
    expect(spy).toHaveBeenLastCalledWith(
      {
        from: '2026-06-24',
        to: '2026-06-24',
        target: { type: 'BRANCH', id: fx.branchId },
        reason: 'holiday.created',
      },
      expect.anything(),
    );

    spy.mockClear();
    await call(app, admin, 'PATCH', `/api/v1/holidays/${national.id}`, {
      date: '2026-12-24',
      version: 1,
    });
    expect(spy.mock.calls.map(([w]) => w.from).sort()).toEqual(['2026-12-24', '2026-12-25']);

    spy.mockClear();
    await call(app, admin, 'DELETE', `/api/v1/holidays/${national.id}`);
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ from: '2026-12-24', reason: 'holiday.deleted' }),
      expect.anything(),
    );
  });

  it('a failed write queues nothing and leaves no audit row', async () => {
    await post(regular());
    const spy = vi.spyOn(attendanceRecompute, 'enqueueForWindow');
    const dup = await post(regular());
    expect(dup.status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
    expect(await auditRows('holiday.created')).toHaveLength(1);
  });

  it('forRange returns national rows plus the given branches, or all rows without a filter', async () => {
    await post(regular());
    await post({ date: '2026-12-26', name: 'DEMO A', holidayType: 'LOCAL', branchId: fx.branchId });
    await post({
      date: '2026-12-27',
      name: 'DEMO B',
      holidayType: 'LOCAL',
      branchId: fx.otherBranchId,
    });
    const names = async (branchIds?: string[]) =>
      (await holidaysService.forRange('2026-12-01', '2026-12-31', branchIds)).map((h) => h.name);
    expect(await names()).toEqual(['DEMO Christmas Day', 'DEMO A', 'DEMO B']);
    expect(await names([fx.branchId])).toEqual(['DEMO Christmas Day', 'DEMO A']);
    expect(await names([])).toEqual(['DEMO Christmas Day']);
    expect(await holidaysService.forRange('2027-01-01', '2027-01-31')).toEqual([]);
  });
});

describe('/me/holidays and access', () => {
  async function linkedEmployee(no: string): Promise<{ actor: Actor; employeeId: string }> {
    const employeeId = await insertEmployee(fx, no);
    const actor = await actorWith(['EMPLOYEE']);
    await testSequelize.query('UPDATE users SET employee_id = :employeeId WHERE id = :id', {
      replacements: { employeeId, id: actor.id },
    });
    return { actor, employeeId };
  }

  it("hides other branches' local holidays and follows the employee's branch history", async () => {
    await post(regular());
    await post({
      date: '2026-03-10',
      name: 'DEMO Mine',
      holidayType: 'LOCAL',
      branchId: fx.branchId,
    });
    await post({
      date: '2026-03-11',
      name: 'DEMO Theirs',
      holidayType: 'LOCAL',
      branchId: fx.otherBranchId,
    });
    // Moved to the other branch in mid-year: its fiesta on 2026-09-01 counts, the first branch's
    // on 2026-09-02 does not, and the first branch's March holiday still does.
    await post({
      date: '2026-09-01',
      name: 'DEMO Theirs Later',
      holidayType: 'LOCAL',
      branchId: fx.otherBranchId,
    });
    await post({
      date: '2026-09-02',
      name: 'DEMO Mine Later',
      holidayType: 'LOCAL',
      branchId: fx.branchId,
    });
    await post(regular({ date: '2025-12-25' }));

    const { actor, employeeId } = await linkedEmployee('H1');
    await employmentFor(employeeId, fx.branchId, '2024-01-01', '2026-06-30');
    await employmentFor(employeeId, fx.otherBranchId, '2026-07-01');

    const res = await call(app, actor, 'GET', '/api/v1/me/holidays?year=2026');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((res.body.data as { name: string }[]).map((h) => h.name)).toEqual([
      'DEMO Mine',
      'DEMO Theirs Later',
      'DEMO Christmas Day',
    ]);

    // An employee with no employment history sees national holidays only.
    const { actor: bare } = await linkedEmployee('H2');
    const bareRes = await call(app, bare, 'GET', '/api/v1/me/holidays?year=2026');
    expect((bareRes.body.data as { name: string }[]).map((h) => h.name)).toEqual([
      'DEMO Christmas Day',
    ]);

    expect((await call(app, actor, 'GET', '/api/v1/me/holidays')).status).toBe(400);
  });

  it('is 404 for an account that is not linked to an employee', async () => {
    const res = await call(app, admin, 'GET', '/api/v1/me/holidays?year=2026');
    expect(res.status).toBe(404);
  });

  it('read is open to payroll officers, manage is not, and employees see neither', async () => {
    const officer = await actorWith(['PAYROLL_OFFICER']);
    const employee = await actorWith(['EMPLOYEE']);
    expect((await call(app, officer, 'GET', '/api/v1/holidays')).status).toBe(200);
    expect((await post(regular(), officer)).status).toBe(403);
    expect((await call(app, employee, 'GET', '/api/v1/holidays')).status).toBe(403);
    const created = (await post(regular())).body.record;
    expect((await call(app, officer, 'DELETE', `/api/v1/holidays/${created.id}`)).status).toBe(403);
  });
});
