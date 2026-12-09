import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { up as seedCompanySettings } from '../src/db/migrations/0009-seed-company-settings.ts';
import { auditService } from '../src/modules/audit/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const TIN = '123-456-789-000';
const TIN_DIGITS = '123456789000';

let app: Express;
let admin: Actor;

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

async function companyVersion(): Promise<number> {
  return (await call(app, admin, 'GET', '/api/v1/company')).body.company.version as number;
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  admin = await actorWith(['SUPER_ADMIN']);
});

afterAll(async () => {
  await testSequelize.close();
});

beforeEach(async () => {
  // The company and settings tables survive resetDb; put them back to the seeded state.
  await testSequelize.query('DELETE FROM companies');
  await testSequelize.query('DELETE FROM system_settings');
  await seedCompanySettings({ context: testSequelize.getQueryInterface() });
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

describe('seed', () => {
  it('has the placeholder company and the six defaults', async () => {
    const company = (await call(app, admin, 'GET', '/api/v1/company')).body.company;
    expect(company).toMatchObject({
      legalName: 'Company name not set',
      tradeName: null,
      tinLast4: null,
      version: 1,
    });
    const { data } = (await call(app, admin, 'GET', '/api/v1/settings')).body;
    expect(data.map((s: { key: string }) => s.key)).toEqual([
      'app.currency',
      'app.timezone',
      'payslip.acknowledgementText',
      'payslip.certifierName',
      'payslip.certifierTitle',
      'payslip.formCode',
    ]);
    const byKey = Object.fromEntries(data.map((s: { key: string; value: unknown }) => [s.key, s.value]));
    expect(byKey['app.timezone']).toBe('Asia/Manila');
    expect(byKey['app.currency']).toBe('PHP');
    expect(data.every((s: { version: number }) => s.version === 1)).toBe(true);
  });

  it('is idempotent', async () => {
    await seedCompanySettings({ context: testSequelize.getQueryInterface() });
    const [[c]] = (await testSequelize.query('SELECT count(*)::int AS n FROM companies')) as [
      { n: number }[],
      unknown,
    ];
    expect(c?.n).toBe(1);
  });
});

describe('company', () => {
  it('stale version rejected', async () => {
    const first = await call(app, admin, 'PUT', '/api/v1/company', {
      legalName: 'First Legal Name',
      version: 1,
    });
    expect(first.status).toBe(200);
    expect(first.body.company.version).toBe(2);
    const second = await call(app, admin, 'PUT', '/api/v1/company', {
      legalName: 'Second Legal Name',
      version: 1,
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('VERSION_CONFLICT');
    const now = (await call(app, admin, 'GET', '/api/v1/company')).body.company;
    expect(now.legalName).toBe('First Legal Name');
    expect(now.version).toBe(2);
    // The rejected save wrote no audit entry.
    expect(await auditRows('company.updated')).toHaveLength(1);
  });

  it('never returns the TIN, only tinLast4, and stores it encrypted', async () => {
    const put = await call(app, admin, 'PUT', '/api/v1/company', { tin: TIN, version: 1 });
    expect(put.status).toBe(200);
    expect(put.body.company.tinLast4).toBe('9000');
    const get = await call(app, admin, 'GET', '/api/v1/company');
    expect(get.body.company.tinLast4).toBe('9000');
    for (const text of [JSON.stringify(put.body), JSON.stringify(get.body)]) {
      expect(text).not.toContain(TIN_DIGITS);
      expect(text).not.toContain(TIN);
      expect(text).not.toContain('tin_enc');
    }
    const [rows] = await testSequelize.query('SELECT tin_enc FROM companies');
    const stored = (rows as { tin_enc: Buffer }[])[0]!.tin_enc;
    expect(stored.toString('utf8')).not.toContain(TIN_DIGITS);
  });

  it('omitted tin is kept, null clears it', async () => {
    await call(app, admin, 'PUT', '/api/v1/company', { tin: TIN, version: 1 });
    const kept = await call(app, admin, 'PUT', '/api/v1/company', {
      tradeName: 'Trade',
      version: 2,
    });
    expect(kept.body.company.tinLast4).toBe('9000');
    expect(kept.body.company.tradeName).toBe('Trade');
    const cleared = await call(app, admin, 'PUT', '/api/v1/company', {
      tin: null,
      tradeName: null,
      version: 3,
    });
    expect(cleared.body.company.tinLast4).toBeNull();
    expect(cleared.body.company.tradeName).toBeNull();
  });

  it.each([['12345678'], ['1234567890123'], ['abc'], ['']])('rejects TIN %j', async (tin) => {
    const res = await call(app, admin, 'PUT', '/api/v1/company', { tin, version: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(await companyVersion()).toBe(1);
  });

  it('rejects unknown fields and a missing version', async () => {
    const unknown = await call(app, admin, 'PUT', '/api/v1/company', { logoFileId: 'x', version: 1 });
    expect(unknown.status).toBe(400);
    const noVersion = await call(app, admin, 'PUT', '/api/v1/company', { legalName: 'X' });
    expect(noVersion.status).toBe(400);
  });

  it('company.updated carries tinLast4 only, never the TIN, anywhere in the row', async () => {
    await call(app, admin, 'PUT', '/api/v1/company', {
      legalName: 'Audited Co',
      tin: TIN,
      sssEmployerNo: '11-2222222-3',
      version: 1,
    });
    const rows = await auditRows('company.updated');
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    const text = JSON.stringify(row);
    expect(text).not.toContain(TIN_DIGITS);
    expect(text).not.toContain(TIN);
    // Employer registration numbers belong to the company, not a person: visible in the audit.
    expect(row.after).toMatchObject({ sssEmployerNo: '11-2222222-3' });
    expect(row.actor_user_id).toBe(admin.id);
    expect(row.before).toMatchObject({ legalName: 'Company name not set', tinLast4: null });
    expect(row.after).toMatchObject({ legalName: 'Audited Co', tinLast4: '9000', version: 2 });
    expect(await auditService.verifyChain()).toMatchObject({ ok: true });
  });
});

describe('settings', () => {
  it('updates a value, bumps the version and audits a visible before/after', async () => {
    const put = await call(app, admin, 'PUT', '/api/v1/settings/payslip.certifierName', {
      value: 'Jane Test',
      version: 1,
    });
    expect(put.status).toBe(200);
    expect(put.body.setting).toEqual({
      key: 'payslip.certifierName',
      value: 'Jane Test',
      version: 2,
    });
    const rows = await auditRows('settings.updated');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.resource_id).toBe('payslip.certifierName');
    // The redactor must not mask these: "settings" contains "tin", the key/value names do not.
    expect(rows[0]!.before).toEqual({ key: 'payslip.certifierName', value: '' });
    expect(rows[0]!.after).toEqual({ key: 'payslip.certifierName', value: 'Jane Test' });
  });

  it('stale version rejected', async () => {
    const url = '/api/v1/settings/payslip.formCode';
    expect((await call(app, admin, 'PUT', url, { value: 'A-1', version: 1 })).status).toBe(200);
    const stale = await call(app, admin, 'PUT', url, { value: 'B-2', version: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const { data } = (await call(app, admin, 'GET', '/api/v1/settings')).body;
    expect(data.find((s: { key: string }) => s.key === 'payslip.formCode').value).toBe('A-1');
  });

  it('an unknown settings key returns 400 VALIDATION_FAILED', async () => {
    const res = await call(app, admin, 'PUT', '/api/v1/settings/app.nonsense', {
      value: 'x',
      version: 1,
    });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it.each([
    ['app.timezone', 'Not/AZone'],
    ['app.currency', 'USD'],
    ['payslip.certifierName', 'x'.repeat(121)],
    ['payslip.certifierTitle', 5],
    ['payslip.acknowledgementText', 'x'.repeat(1001)],
    ['payslip.formCode', 'x'.repeat(41)],
  ])('rejects an invalid value for %s', async (key, value) => {
    const res = await call(app, admin, 'PUT', `/api/v1/settings/${key}`, { value, version: 1 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('accepts boundary lengths and a valid timezone', async () => {
    const tz = await call(app, admin, 'PUT', '/api/v1/settings/app.timezone', {
      value: 'Asia/Tokyo',
      version: 1,
    });
    expect(tz.status).toBe(200);
    expect(tz.body.setting.value).toBe('Asia/Tokyo');
    const ack = await call(app, admin, 'PUT', '/api/v1/settings/payslip.acknowledgementText', {
      value: 'x'.repeat(1000),
      version: 1,
    });
    expect(ack.status).toBe(200);
  });
});
