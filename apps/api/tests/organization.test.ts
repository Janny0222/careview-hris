import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { organizationService } from '../src/modules/organization/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, resetSettings, testSequelize } from './setup/db.ts';

let app: Express;
let admin: Actor;

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

const createBranch = (code: string, extra: object = {}) =>
  call(app, admin, 'POST', '/api/v1/org/branches', { code, name: `Branch ${code}`, ...extra });

beforeAll(async () => {
  await resetDb();
  await resetSettings();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
});

beforeEach(async () => {
  await testSequelize.query(
    'TRUNCATE branches, departments, positions, cost_centers RESTART IDENTITY CASCADE',
  );
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterAll(async () => {
  await testSequelize.close();
});

describe('seed', () => {
  it('has the six employment types after migrate', async () => {
    const res = await call(app, admin, 'GET', '/api/v1/org/employment-types');
    expect(res.status).toBe(200);
    const byCode = Object.fromEntries(
      res.body.data.map((r: { code: string; isRegular: boolean }) => [r.code, r.isRegular]),
    );
    expect(byCode).toEqual({
      CONTRACTUAL: false,
      PART_TIME: false,
      PROBATIONARY: false,
      PROJECT_BASED: false,
      REGULAR: true,
      SEASONAL: false,
    });
  });
});

describe('organization records', () => {
  it('creates a branch, rejects a duplicate code, and frees the code on archive', async () => {
    const first = await createBranch('MNL', { region: 'NCR' });
    expect(first.status).toBe(201);
    expect(first.body.record).toMatchObject({
      code: 'MNL',
      name: 'Branch MNL',
      region: 'NCR',
      archivedAt: null,
      version: 1,
    });

    const dup = await createBranch('mnl');
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CONFLICT');

    const archived = await call(
      app,
      admin,
      'POST',
      `/api/v1/org/branches/${first.body.record.id}/archive`,
      { reason: 'Closed', version: 1 },
    );
    expect(archived.status).toBe(200);
    expect(archived.body.record.archivedAt).not.toBeNull();

    expect((await createBranch('MNL')).status).toBe(201);
    // Archived rows are hidden unless asked for.
    const live = await call(app, admin, 'GET', '/api/v1/org/branches');
    expect(live.body.data).toHaveLength(1);
    const all = await call(app, admin, 'GET', '/api/v1/org/branches?includeArchived=true');
    expect(all.body.data).toHaveLength(2);
  });

  it('a stale version on PATCH is a 409 VERSION_CONFLICT', async () => {
    const { id } = (await createBranch('CEB')).body.record;
    const url = `/api/v1/org/branches/${id}`;
    const ok = await call(app, admin, 'PATCH', url, { name: 'Cebu', version: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body.record).toMatchObject({ name: 'Cebu', version: 2 });
    const stale = await call(app, admin, 'PATCH', url, { name: 'Cebu 2', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
  });

  it('archive without a reason is a 400', async () => {
    const { id } = (await createBranch('DVO')).body.record;
    const res = await call(app, admin, 'POST', `/api/v1/org/branches/${id}/archive`, {
      version: 1,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('writes org.created, org.updated and org.archived audits for the branch', async () => {
    const { id } = (await createBranch('BAG')).body.record;
    await call(app, admin, 'PATCH', `/api/v1/org/branches/${id}`, { name: 'Baguio', version: 1 });
    await call(app, admin, 'POST', `/api/v1/org/branches/${id}/archive`, {
      reason: 'Merged',
      version: 2,
    });
    for (const action of ['org.created', 'org.updated', 'org.archived']) {
      const rows = await auditRows(action);
      expect(rows, action).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        resource_type: 'branch',
        resource_id: id,
        actor_user_id: admin.id,
      });
    }
    expect((await auditRows('org.archived'))[0]!.reason).toBe('Merged');
    expect((await auditRows('org.updated'))[0]!.after).toMatchObject({ name: 'Baguio' });
  });

  it('PAYROLL_OFFICER can read but not write', async () => {
    const po = await actorWith(['PAYROLL_OFFICER']);
    expect((await call(app, po, 'GET', '/api/v1/org/branches')).status).toBe(200);
    const res = await call(app, po, 'POST', '/api/v1/org/branches', { code: 'X', name: 'X' });
    expect(res.status).toBe(403);
  });

  it('an unknown kind is a 404', async () => {
    expect((await call(app, admin, 'GET', '/api/v1/org/nope')).status).toBe(404);
    expect((await call(app, admin, 'POST', '/api/v1/org/nope', {})).status).toBe(404);
  });

  it('departments take a parent and positions a department', async () => {
    const parent = await call(app, admin, 'POST', '/api/v1/org/departments', {
      code: 'OPS',
      name: 'Operations',
    });
    expect(parent.status).toBe(201);
    const child = await call(app, admin, 'POST', '/api/v1/org/departments', {
      code: 'OPS-1',
      name: 'Operations 1',
      parentId: parent.body.record.id,
    });
    expect(child.body.record.parentId).toBe(parent.body.record.id);
    const pos = await call(app, admin, 'POST', '/api/v1/org/positions', {
      code: 'CLERK',
      title: 'Clerk',
      departmentId: parent.body.record.id,
    });
    expect(pos.status).toBe(201);
    expect(pos.body.record).toMatchObject({ title: 'Clerk', jobLevel: null });
    const missing = await call(app, admin, 'POST', '/api/v1/org/positions', {
      code: 'GHOST',
      title: 'Ghost',
      departmentId: '0197a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b',
    });
    expect(missing.status).toBe(400);
  });

  it('resolveRefStrict matches code or name case-insensitively, active records only', async () => {
    const { id } = (await createBranch('ILO')).body.record;
    const found = { status: 'found', id };
    expect(await organizationService.resolveRefStrict('branches', 'ilo')).toEqual(found);
    expect(await organizationService.resolveRefStrict('branches', 'branch ilo')).toEqual(found);
    expect(await organizationService.resolveRefStrict('branches', 'nope')).toEqual({
      status: 'unknown',
    });
    expect(
      await organizationService.resolveRefStrict('employment-types', 'part-time'),
    ).toMatchObject({ status: 'found' });
    await call(app, admin, 'POST', `/api/v1/org/branches/${id}/archive`, {
      reason: 'Closed',
      version: 1,
    });
    expect(await organizationService.resolveRefStrict('branches', 'ILO')).toEqual({
      status: 'unknown',
    });
    expect(await organizationService.listActive('branches')).toEqual([]);
  });

  it('resolveRefStrict reports AMBIGUOUS when two live records share a name, and code wins', async () => {
    const a = (await createBranch('DUP1', { name: 'Shared Name' })).body.record;
    const b = (await createBranch('DUP2', { name: 'Shared Name' })).body.record;
    expect(await organizationService.resolveRefStrict('branches', 'shared name')).toEqual({
      status: 'ambiguous',
    });
    expect(await organizationService.resolveRefStrict('branches', 'dup2')).toEqual({
      status: 'found',
      id: b.id,
    });
    expect(await organizationService.resolveRefStrict('branches', 'no such')).toEqual({
      status: 'unknown',
    });
    await call(app, admin, 'POST', `/api/v1/org/branches/${b.id}/archive`, {
      reason: 'Closed',
      version: 1,
    });
    expect(await organizationService.resolveRefStrict('branches', 'Shared Name')).toEqual({
      status: 'found',
      id: a.id,
    });
  });
});

describe('Phase 3 settings', () => {
  it('rejects an uncompilable employee.numberPattern', async () => {
    const res = await call(app, admin, 'PUT', '/api/v1/settings/employee.numberPattern', {
      value: '([',
      version: 1,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('accepts a valid pattern and a pad length, and bounds the pad length', async () => {
    const pattern = await call(app, admin, 'PUT', '/api/v1/settings/employee.numberPattern', {
      value: 'CV-\\d{4}',
      version: 1,
    });
    expect(pattern.status).toBe(200);
    const pad = await call(app, admin, 'PUT', '/api/v1/settings/import.employeeNoPadLength', {
      value: 21,
      version: 1,
    });
    expect(pad.status).toBe(400);
    await resetSettings();
  });
});
