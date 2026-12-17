import { AUDIT_ACTIONS } from '@careview/shared';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createSequelize } from '../src/db/sequelize.ts';
import { getAuditContext } from '../src/middleware/audit-context.ts';
import { auditService, GENESIS_HASH, type AuditEntry } from '../src/modules/audit/index.ts';
import { listAuditLogs } from '../src/modules/audit/audit.controller.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const entry = (over: Partial<AuditEntry> = {}): AuditEntry => ({
  action: 'user.created',
  resourceType: 'user',
  resourceId: 'r1',
  correlationId: 'corr-1',
  ...over,
});

const ACTOR = '0197a1b2-c3d4-7e5f-8a6b-1c2d3e4f5a6b';

async function rows(): Promise<Record<string, unknown>[]> {
  const [r] = await testSequelize.query('SELECT * FROM audit.audit_logs ORDER BY id');
  return r as Record<string, unknown>[];
}

afterAll(async () => {
  await testSequelize.close();
});

describe('audit log', () => {
  beforeEach(resetDb);

  it('records 3 entries and verifyChain returns ok with count 3', async () => {
    await auditService.record(entry({ resourceId: 'a', actorUserId: ACTOR, reason: 'why' }));
    await auditService.record(entry({ resourceId: 'b', before: { n: 1 }, after: { n: 2 } }));
    await auditService.record(
      entry({ action: 'auth.login', resourceId: undefined, actorIp: '1.2.3.4' }),
    );
    expect(await auditService.verifyChain()).toEqual({ ok: true, count: 3 });
    const r = await rows();
    expect(r[0]?.prev_hash).toBe(GENESIS_HASH);
    expect(r[1]?.prev_hash).toBe(r[0]?.hash);
    expect(r[2]?.prev_hash).toBe(r[1]?.hash);
  });

  it('verifyChain is ok on an empty log', async () => {
    expect(await auditService.verifyChain()).toEqual({ ok: true, count: 0 });
  });

  it('the app role cannot UPDATE, DELETE or TRUNCATE', async () => {
    await auditService.record(entry());
    const app = createSequelize(process.env.DATABASE_URL_TEST as string);
    try {
      await expect(app.query("UPDATE audit.audit_logs SET action = 'x'")).rejects.toThrow(
        /permission denied/i,
      );
      await expect(app.query('DELETE FROM audit.audit_logs')).rejects.toThrow(/permission denied/i);
      await expect(app.query('TRUNCATE audit.audit_logs')).rejects.toThrow(/permission denied/i);
    } finally {
      await app.close();
    }
  });

  it('the trigger blocks UPDATE and DELETE even for the owner', async () => {
    await auditService.record(entry());
    await expect(testSequelize.query("UPDATE audit.audit_logs SET action = 'x'")).rejects.toThrow(
      /append-only/,
    );
    await expect(testSequelize.query('DELETE FROM audit.audit_logs')).rejects.toThrow(
      /append-only/,
    );
  });

  it('tampering via the owner role is detected at the tampered id', async () => {
    await auditService.record(entry({ resourceId: 'a' }));
    await auditService.record(entry({ resourceId: 'b' }));
    await auditService.record(entry({ resourceId: 'c' }));
    const target = (await rows())[1]?.id;
    await testSequelize.query(
      'ALTER TABLE audit.audit_logs DISABLE TRIGGER audit_logs_append_only',
    );
    try {
      await testSequelize.query("UPDATE audit.audit_logs SET action = 'x' WHERE id = :id", {
        replacements: { id: target },
      });
    } finally {
      await testSequelize.query(
        'ALTER TABLE audit.audit_logs ENABLE TRIGGER audit_logs_append_only',
      );
    }
    expect(await auditService.verifyChain()).toEqual({ ok: false, brokenAtId: String(target) });
  });

  it('deleting a middle row (trigger disabled) breaks the chain at the next row', async () => {
    for (const id of ['a', 'b', 'c']) await auditService.record(entry({ resourceId: id }));
    const r = await rows();
    await testSequelize.query(
      'ALTER TABLE audit.audit_logs DISABLE TRIGGER audit_logs_append_only',
    );
    try {
      await testSequelize.query('DELETE FROM audit.audit_logs WHERE id = :id', {
        replacements: { id: r[1]?.id },
      });
    } finally {
      await testSequelize.query(
        'ALTER TABLE audit.audit_logs ENABLE TRIGGER audit_logs_append_only',
      );
    }
    expect(await auditService.verifyChain()).toEqual({ ok: false, brokenAtId: String(r[2]?.id) });
  });

  it('prev_hash fork rejected', async () => {
    await auditService.record(entry({ resourceId: 'parent' }));
    const [parent] = await rows();
    // The migrator can insert directly: only the unique index stops a second row chained to the
    // same predecessor.
    await expect(
      testSequelize.query(
        `INSERT INTO audit.audit_logs (action, resource_type, correlation_id, prev_hash, hash)
         VALUES ('user.created', 'user', 'fork', :prev, :hash)`,
        { replacements: { prev: parent?.prev_hash, hash: 'f'.repeat(64) } },
      ),
    ).rejects.toMatchObject({ parent: { code: '23505' } });
  });

  it('chain survives concurrent inserts', async () => {
    await Promise.all(
      Array.from({ length: 50 }, (_, i) => auditService.record(entry({ resourceId: `c${i}` }))),
    );
    expect(await auditService.verifyChain()).toEqual({ ok: true, count: 50 });
  });

  it('works inside a caller transaction and rolls back with it', async () => {
    const { sequelize } = await import('../src/db/sequelize.ts'); // app-role instance
    await auditService.record(entry({ resourceId: 'kept' }));
    await expect(
      sequelize.transaction(async (t) => {
        await auditService.record(entry({ resourceId: 'rolled-back' }), { transaction: t });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await sequelize.transaction((t) =>
      auditService.record(entry({ resourceId: 'committed' }), { transaction: t }),
    );
    expect(await auditService.verifyChain()).toEqual({ ok: true, count: 2 });
  });

  it('redacts sensitive keys recursively in before and after', async () => {
    await auditService.record(
      entry({
        before: { users: [{ password: 'p', name: 'B', nested: { apiToken: 't' } }] },
        after: { password: 'x', name: 'A', employee: { sss_number: '1', tin: '2', ok: 3 } },
      }),
    );
    const [r] = await rows();
    expect(r?.after).toEqual({
      password: '[REDACTED]',
      name: 'A',
      employee: { sss_number: '[REDACTED]', tin: '[REDACTED]', ok: 3 },
    });
    expect(r?.before).toEqual({
      users: [{ password: '[REDACTED]', name: 'B', nested: { apiToken: '[REDACTED]' } }],
    });
    expect(await auditService.verifyChain()).toEqual({ ok: true, count: 1 });
  });

  it('stores nulls for missing optional fields and verifies with unusual JSON values', async () => {
    await auditService.record(
      entry({
        resourceId: undefined,
        before: {
          b: 2,
          a: [3, { z: 1, y: undefined }],
          d: new Date('2026-01-01T00:00:00.123Z'),
          big: 1e21,
        },
        after: 'plain string',
      }),
    );
    const [r] = await rows();
    expect(r?.actor_user_id).toBeNull();
    expect(r?.resource_id).toBeNull();
    expect(await auditService.verifyChain()).toEqual({ ok: true, count: 1 });
  });
});

describe('getAuditContext', () => {
  it('reads user, ip and correlation id defensively', () => {
    const base = { ip: '9.9.9.9', id: 'cid' } as never;
    expect(getAuditContext(base)).toEqual({
      actorUserId: null,
      actorIp: '9.9.9.9',
      correlationId: 'cid',
    });
    expect(
      getAuditContext({ ...(base as object), auth: { userId: ACTOR, sessionId: 's1' } } as never)
        .actorUserId,
    ).toBe(ACTOR);
  });

  it('createApp exposes req.auditContext reflecting later-set req.auth', async () => {
    const app = createApp({
      extraRoutes: (r) => {
        r.use((req, _res, next) => {
          req.auth = { userId: ACTOR, sessionId: 's1' };
          next();
        });
        r.get('/ctx', (req, res) => res.json(req.auditContext));
      },
    });
    const res = await request(app).get('/ctx');
    expect(res.body.actorUserId).toBe(ACTOR);
    expect(res.body.correlationId).toBe(res.headers['x-request-id']);
  });
});

describe('GET audit logs (handler mounted by test)', () => {
  beforeEach(resetDb);
  const app = () =>
    createApp({
      extraRoutes: (r) => {
        // The real route (/api/v1/audit-logs) needs audit:read; this tests the listing itself.
        r.get('/test/audit-logs', listAuditLogs(auditService));
      },
    });

  it('paginates newest first with the list envelope', async () => {
    for (let i = 0; i < 5; i++) await auditService.record(entry({ resourceId: `p${i}` }));
    const res = await request(app()).get('/test/audit-logs?page=2&pageSize=2');
    expect(res.status).toBe(200);
    expect(res.body.meta).toEqual({ page: 2, pageSize: 2, total: 5 });
    expect(res.body.data.map((d: { resourceId: string }) => d.resourceId)).toEqual(['p2', 'p1']);
    expect(typeof res.body.data[0].id).toBe('string');
  });

  it('filters by action, resourceType, resourceId, actorUserId and date range', async () => {
    await auditService.record(
      entry({ action: 'auth.login', resourceType: 'session', resourceId: 's1' }),
    );
    await auditService.record(entry({ resourceId: 'u1', actorUserId: ACTOR }));
    await auditService.record(entry({ resourceId: 'u2' }));
    const get = (q: string) => request(app()).get(`/test/audit-logs?${q}`);
    expect((await get('action=auth.login')).body.meta.total).toBe(1);
    expect((await get('resourceType=user')).body.meta.total).toBe(2);
    expect((await get('resourceId=u2')).body.meta.total).toBe(1);
    expect((await get(`actorUserId=${ACTOR}`)).body.meta.total).toBe(1);
    expect((await get('from=2999-01-01T00:00:00Z')).body.meta.total).toBe(0);
    expect((await get('to=2999-01-01T00:00:00Z')).body.meta.total).toBe(3);
    expect((await get('from=2000-01-01T00:00:00Z&to=2999-01-01T00:00:00Z')).body.meta.total).toBe(
      3,
    );
  });

  it.each([
    'page=0',
    'pageSize=101',
    'page=abc',
    'action=not.an.action',
    'actorUserId=nope',
    'from=yesterday',
  ])('rejects invalid query %s with 400 VALIDATION_FAILED', async (q) => {
    const res = await request(app()).get(`/test/audit-logs?${q}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('AUDIT_ACTIONS holds the 87 fixed action names', () => {
    expect(AUDIT_ACTIONS).toHaveLength(87);
  });
});
