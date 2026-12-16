import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { payRulesService } from '../src/modules/holidays/index.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { actorWith, call, type Actor } from './setup/actors.ts';
import { resetAttendanceConfig, resetDb, testSequelize } from './setup/db.ts';

let app: Express;
let maker: Actor;
let checker: Actor;
let third: Actor;

const DAY_TYPES = [
  'ORDINARY',
  'REST_DAY',
  'SPECIAL_NON_WORKING',
  'SPECIAL_NON_WORKING_REST_DAY',
  'REGULAR',
  'REGULAR_REST_DAY',
  'DOUBLE_REGULAR',
  'DOUBLE_REGULAR_REST_DAY',
  'SPECIAL_WORKING',
];
/** A well-formed (synthetic) multiplier set; not a statement of the law. */
const rules = () =>
  Object.fromEntries(
    DAY_TYPES.map((k) => [k, { worked: '1.50', notWorked: null, ot: '1.75', ndPremium: '0.10' }]),
  );
const body = (over: Record<string, unknown> = {}) => ({
  validFrom: '2027-01-01',
  rules: rules(),
  sourceReference: 'DEMO advisory 2027-01',
  ...over,
});
const create = (over: Record<string, unknown> = {}, actor = maker) =>
  call(app, actor, 'POST', '/api/v1/holiday-pay-rules', body(over));
const activate = (id: string, actor = checker, sourceReference = 'DEMO advisory (verified)') =>
  call(app, actor, 'POST', `/api/v1/holiday-pay-rules/${id}/activate`, {
    sourceReference,
    verifiedAgainstSource: true,
  });

async function auditRows(action: string): Promise<Record<string, unknown>[]> {
  const [rows] = await testSequelize.query(
    'SELECT * FROM audit.audit_logs WHERE action = :action ORDER BY id',
    { replacements: { action } },
  );
  return rows as Record<string, unknown>[];
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  app = createApp();
  maker = await actorWith(['SUPER_ADMIN']);
  checker = await actorWith(['SUPER_ADMIN']);
  third = await actorWith(['SUPER_ADMIN']);
});

beforeEach(async () => {
  await resetAttendanceConfig();
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
});

afterAll(async () => {
  await resetAttendanceConfig();
  await testSequelize.close();
});

describe('seeded rule', () => {
  it('is one DRAFT, marked NOT VALIDATED, and nothing is ever active after migrate', async () => {
    const list = await call(app, maker, 'GET', '/api/v1/holiday-pay-rules');
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    const [seed] = list.body.data;
    expect(seed).toMatchObject({
      version: 1,
      status: 'DRAFT',
      validFrom: '2000-01-01',
      validTo: null,
      createdBy: null,
      activatedBy: null,
      activatedAt: null,
    });
    expect(seed.sourceReference).toBe(
      'Labor Code Arts. 87, 93, 94, 86; DOLE holiday advisories — NOT VALIDATED',
    );
    const [rows] = await testSequelize.query(
      "SELECT count(*)::int AS n FROM holiday_pay_rules WHERE status <> 'DRAFT'",
    );
    expect((rows as { n: number }[])[0]!.n).toBe(0);
    expect(
      (await call(app, maker, 'GET', '/api/v1/holiday-pay-rules?status=ACTIVE')).body.data,
    ).toEqual([]);
  });

  it('holds the doc 07 section 5 multipliers as decimal strings', async () => {
    const seed = (await payRulesService.list('DRAFT'))[0]!;
    expect(Object.keys(seed.rules).sort()).toEqual([...DAY_TYPES].sort());
    const r = seed.rules;
    expect(r.ORDINARY).toEqual({ worked: '1.00', notWorked: null, ot: '1.25', ndPremium: '0.10' });
    expect(r.REST_DAY).toMatchObject({ worked: '1.30', ot: '1.69' });
    expect(r.SPECIAL_NON_WORKING).toMatchObject({ worked: '1.30', notWorked: null, ot: '1.69' });
    expect(r.SPECIAL_NON_WORKING_REST_DAY).toMatchObject({ worked: '1.50', ot: '1.95' });
    expect(r.REGULAR).toMatchObject({ worked: '2.00', notWorked: '1.00', ot: '2.60' });
    expect(r.REGULAR_REST_DAY).toMatchObject({ worked: '2.60', notWorked: '1.00', ot: '3.38' });
    expect(r.DOUBLE_REGULAR).toMatchObject({ worked: '3.00', notWorked: '2.00', ot: '3.90' });
    expect(r.DOUBLE_REGULAR_REST_DAY).toMatchObject({
      worked: '3.90',
      notWorked: '2.00',
      ot: '5.07',
    });
    expect(r.SPECIAL_WORKING).toMatchObject({ worked: '1.00', notWorked: null, ot: '1.25' });
    for (const v of Object.values(r)) expect(v.ndPremium).toBe('0.10');
  });
});

describe('maker-checker', () => {
  it('rejects activation by the creator and allows a different user', async () => {
    const draft = (await create()).body.record;
    expect(draft).toMatchObject({ version: 2, status: 'DRAFT', createdBy: maker.id });

    const same = await activate(draft.id, maker);
    expect(same.status).toBe(409);
    expect(same.body.error.code).toBe('SAME_AUTHOR');
    expect((await payRulesService.get(draft.id)).status).toBe('DRAFT');
    expect(await auditRows('holiday_pay_rule.activated')).toHaveLength(0);

    const ok = await activate(draft.id, checker, 'DEMO advisory (verified)');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.record).toMatchObject({
      status: 'ACTIVE',
      activatedBy: checker.id,
      createdBy: maker.id,
      sourceReference: 'DEMO advisory (verified)',
    });
    expect(ok.body.record.activatedAt).toEqual(expect.any(String));
    expect(await auditRows('holiday_pay_rule.activated')).toHaveLength(1);
  });

  it('the service enforces it too, and the seeded draft (no author) can be activated by anyone', async () => {
    const draft = await payRulesService.create(
      body() as Parameters<typeof payRulesService.create>[0],
      maker.id,
      { correlationId: 't' },
    );
    await expect(
      payRulesService.activate(draft.id, maker.id, {
        sourceReference: 'DEMO advisory (verified)',
        verifiedAgainstSource: true,
      }),
    ).rejects.toMatchObject({ status: 409, code: 'SAME_AUTHOR' });

    const seed = (await payRulesService.list('DRAFT')).find((r) => r.version === 1)!;
    const res = await activate(seed.id, maker);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.record).toMatchObject({ status: 'ACTIVE', activatedBy: maker.id });
  });

  it('an editor cannot activate: edit-then-self-activate, and A creates / B edits / A activates', async () => {
    // The seeded draft has no author, but whoever edits it becomes one.
    const seed = (await payRulesService.list('DRAFT')).find((r) => r.version === 1)!;
    const edit = await call(app, maker, 'PATCH', `/api/v1/holiday-pay-rules/${seed.id}`, {
      rules: rules(),
      rowVersion: seed.rowVersion,
    });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    expect(edit.body.record.editorIds).toEqual([maker.id]);
    const self = await activate(seed.id, maker);
    expect(self.status).toBe(409);
    expect(self.body.error.code).toBe('SAME_AUTHOR');

    const draft = (await create()).body.record; // maker creates
    expect(draft.editorIds).toEqual([maker.id]);
    const bEdit = await call(app, checker, 'PATCH', `/api/v1/holiday-pay-rules/${draft.id}`, {
      sourceReference: 'DEMO advisory 2027-03',
      rowVersion: 1,
    });
    expect(bEdit.body.record.editorIds).toEqual([maker.id, checker.id]);
    expect((await activate(draft.id, maker)).body.error.code).toBe('SAME_AUTHOR');
    expect((await activate(draft.id, checker)).body.error.code).toBe('SAME_AUTHOR');
    const ok = await activate(draft.id, third);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.record.activatedBy).toBe(third.id);
  });

  it('activation needs a new source reference and the verification flag', async () => {
    const seed = (await payRulesService.list('DRAFT')).find((r) => r.version === 1)!;
    const url = `/api/v1/holiday-pay-rules/${seed.id}/activate`;
    const bad = async (b: object) => (await call(app, checker, 'POST', url, b)).status;
    // The unchanged marker text, in any case, is refused.
    expect(await bad({ sourceReference: seed.sourceReference, verifiedAgainstSource: true })).toBe(
      400,
    );
    expect(
      await bad({ sourceReference: 'checked - not validated yet', verifiedAgainstSource: true }),
    ).toBe(400);
    expect(await bad({ sourceReference: 'Short', verifiedAgainstSource: true })).toBe(400);
    expect(await bad({ sourceReference: 'DEMO advisory (verified)' })).toBe(400);
    expect(
      await bad({ sourceReference: 'DEMO advisory (verified)', verifiedAgainstSource: false }),
    ).toBe(400);
    expect((await payRulesService.get(seed.id)).status).toBe('DRAFT');
    // The service refuses the same, and a source equal to the stored one.
    await expect(
      payRulesService.activate(seed.id, checker.id, {
        sourceReference: seed.sourceReference,
        verifiedAgainstSource: true,
      }),
    ).rejects.toMatchObject({ status: 400 });
    const ok = await activate(seed.id, checker);
    expect(ok.status).toBe(200);
    const audit = (await auditRows('holiday_pay_rule.activated'))[0]!;
    expect(audit.reason).toContain('NOT VALIDATED');
    expect(audit.reason).toContain('DEMO advisory (verified)');
  });

  it('activation needs holiday_pay_rule:activate, not just read', async () => {
    const officer = await actorWith(['PAYROLL_OFFICER']);
    const draft = (await create()).body.record;
    expect((await call(app, officer, 'GET', '/api/v1/holiday-pay-rules')).status).toBe(200);
    expect((await create({}, officer)).status).toBe(403);
    expect((await activate(draft.id, officer)).status).toBe(403);
    const employee = await actorWith(['EMPLOYEE']);
    expect((await call(app, employee, 'GET', '/api/v1/holiday-pay-rules')).status).toBe(403);
  });
});

describe('versions', () => {
  it('edits a draft (version checked) but not an active rule', async () => {
    const draft = (await create()).body.record;
    const edited = await call(app, maker, 'PATCH', `/api/v1/holiday-pay-rules/${draft.id}`, {
      sourceReference: 'DEMO advisory 2027-02',
      rowVersion: 1,
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.record).toMatchObject({
      sourceReference: 'DEMO advisory 2027-02',
      rowVersion: 2,
    });
    const stale = await call(app, maker, 'PATCH', `/api/v1/holiday-pay-rules/${draft.id}`, {
      sourceReference: 'again',
      rowVersion: 1,
    });
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');

    await activate(draft.id);
    const afterActive = await call(app, maker, 'PATCH', `/api/v1/holiday-pay-rules/${draft.id}`, {
      sourceReference: 'late edit',
      rowVersion: 3,
    });
    expect(afterActive.status).toBe(409);
    expect(afterActive.body.error.code).toBe('INVALID_STATE');
    expect((await activate(draft.id)).body.error.code).toBe('INVALID_STATE');
    expect(await auditRows('holiday_pay_rule.updated')).toHaveLength(1);
  });

  it('activation closes the previous open-ended version; retiring ends a version', async () => {
    const seed = (await payRulesService.list('DRAFT'))[0]!;
    await activate(seed.id);
    const next = (await create({ validFrom: '2027-01-01' })).body.record;
    const res = await activate(next.id);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const list = (await call(app, maker, 'GET', '/api/v1/holiday-pay-rules')).body.data;
    expect(
      list.map((r: { version: number; status: string; validTo: string | null }) => [
        r.version,
        r.status,
        r.validTo,
      ]),
    ).toEqual([
      [2, 'ACTIVE', null],
      [1, 'ACTIVE', '2026-12-31'],
    ]);

    const retired = await call(app, maker, 'POST', `/api/v1/holiday-pay-rules/${next.id}/retire`, {
      reason: 'Superseded by advisory',
    });
    expect(await auditRows('holiday_pay_rule.closed')).toHaveLength(1);
    expect(retired.status, JSON.stringify(retired.body)).toBe(200);
    expect(retired.body.record.status).toBe('RETIRED');
    expect(await auditRows('holiday_pay_rule.retired')).toHaveLength(1);
    const again = await call(app, maker, 'POST', `/api/v1/holiday-pay-rules/${next.id}/retire`, {});
    expect(again.body.error.code).toBe('INVALID_STATE');
    const draft = (await create()).body.record;
    expect(
      (await call(app, maker, 'POST', `/api/v1/holiday-pay-rules/${draft.id}/retire`, {})).status,
    ).toBe(409);
  });

  it('answers 409 POLICY_OVERLAP when an activation overlaps an active version', async () => {
    const seed = (await payRulesService.list('DRAFT'))[0]!;
    await activate(seed.id); // 2000-01-01 open-ended
    // Starts before the active version, so it cannot take over by closing it.
    const early = (await create({ validFrom: '1999-01-01' })).body.record;
    const res = await activate(early.id);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('POLICY_OVERLAP');
    // A bounded draft inside the open-ended active version overlaps it too.
    const bounded = (await create({ validFrom: '2026-01-01', validTo: '2026-12-31' })).body.record;
    expect((await activate(bounded.id)).body.error.code).toBe('POLICY_OVERLAP');
    expect((await payRulesService.get(bounded.id)).status).toBe('DRAFT');
  });

  it('drafts may overlap each other freely', async () => {
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(201);
  });
});

describe('validation', () => {
  it.each([
    [
      'a missing day type',
      () => {
        const r = rules();
        delete (r as Record<string, unknown>).DOUBLE_REGULAR;
        return { rules: r };
      },
    ],
    ['an unknown day type', () => ({ rules: { ...rules(), HALF_DAY: rules().ORDINARY } })],
    [
      'a numeric multiplier',
      () => ({
        rules: {
          ...rules(),
          ORDINARY: { worked: 1, notWorked: null, ot: '1.25', ndPremium: '0.10' },
        },
      }),
    ],
    [
      'a malformed multiplier',
      () => ({
        rules: {
          ...rules(),
          ORDINARY: { worked: '1,25', notWorked: null, ot: '1.25', ndPremium: '0.10' },
        },
      }),
    ],
    [
      'a missing notWorked',
      () => ({
        rules: { ...rules(), ORDINARY: { worked: '1.00', ot: '1.25', ndPremium: '0.10' } },
      }),
    ],
    ['no source reference', () => ({ sourceReference: '' })],
    ['validTo before validFrom', () => ({ validTo: '2026-12-31' })],
  ])('rejects %s', async (_name, make) => {
    const res = await create(make());
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });
});
