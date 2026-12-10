import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createBoss, setBoss } from '../src/jobs/boss.ts';
import { registerHandlers } from '../src/jobs/handlers/index.ts';
import {
  completeJob,
  enqueue,
  failJob,
  findJobProgress,
  reportProgress,
} from '../src/jobs/progress.ts';
import { runEachJob } from '../src/jobs/run-job.ts';
import { ensureQueues, QUEUES } from '../src/jobs/queues.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { sequelizeTxAdapter } from '../src/db/tx-adapter.ts';
import { rbacService } from '../src/modules/rbac/index.ts';
import { AppError } from '../src/utils/app-error.ts';
import { actorWith, call } from './setup/actors.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const boss = createBoss(process.env.DATABASE_URL_TEST as string);

async function progressRows(jobId?: string) {
  const [rows] = await testSequelize.query(
    jobId ? 'SELECT * FROM jobs_progress WHERE job_id = :jobId' : 'SELECT * FROM jobs_progress',
    { replacements: { jobId } },
  );
  return rows as Record<string, unknown>[];
}

async function pgbossJobs(name: string) {
  const [rows] = await sequelize.query('SELECT id, state FROM pgboss.job WHERE name = :name', {
    replacements: { name },
  });
  return rows as { id: string; state: string }[];
}

async function waitFor<T>(
  probe: () => Promise<T | undefined | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await probe();
    if (v) return v;
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  await resetDb();
  rbacService.clearCache();
  // Starting as the app role also proves it may install and migrate pg-boss's own schema.
  await boss.start();
  setBoss(boss);
  await ensureQueues(boss);
  await boss.deleteAllJobs(QUEUES.systemPing);
});

afterAll(async () => {
  setBoss(undefined);
  await boss.stop({ graceful: true, timeout: 5000 });
  await sequelize.close();
  await testSequelize.close();
});

describe('queues', () => {
  it('the import queue outlives a 50k-row commit (expiry 2 h, not the 15 min default)', async () => {
    expect((await boss.getQueue(QUEUES.employeeImport))?.expireInSeconds).toBe(7200);
  });
});

describe('transactional enqueue', () => {
  it('a rolled back transaction leaves no job and no progress row', async () => {
    const before = (await pgbossJobs(QUEUES.systemPing)).length;
    const t = await sequelize.transaction();
    const id = await enqueue(QUEUES.systemPing, {}, { transaction: t, createdBy: null });
    // Visible inside the transaction only.
    expect(await progressRows(id)).toHaveLength(0);
    await t.rollback();
    expect(await progressRows()).toHaveLength(0);
    expect((await pgbossJobs(QUEUES.systemPing)).length).toBe(before);
    expect((await pgbossJobs(QUEUES.systemPing)).map((j) => j.id)).not.toContain(id);
  });

  it('a committed transaction keeps both the job and a QUEUED progress row', async () => {
    const t = await sequelize.transaction();
    const id = await enqueue(QUEUES.systemPing, { a: 1 }, { transaction: t, createdBy: null });
    await t.commit();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect((await pgbossJobs(QUEUES.systemPing)).find((j) => j.id === id)?.state).toBe('created');
    const [row] = await progressRows(id);
    expect(row).toMatchObject({ queue: 'system-ping', status: 'QUEUED', progress: 0 });
    await boss.deleteAllJobs(QUEUES.systemPing);
  });

  it('enqueue without a transaction is atomic on its own', async () => {
    const id = await enqueue(QUEUES.systemPing, {}, { createdBy: null });
    expect(await progressRows(id)).toHaveLength(1);
    expect((await pgbossJobs(QUEUES.systemPing)).map((j) => j.id)).toContain(id);
    await boss.deleteAllJobs(QUEUES.systemPing);
  });

  it('the Sequelize adapter returns rows for INSERT ... RETURNING', async () => {
    const t = await sequelize.transaction();
    try {
      const { rows } = await sequelizeTxAdapter(t).executeSql(
        'INSERT INTO jobs_progress (job_id, queue) VALUES ($1, $2) RETURNING job_id, status',
        ['adapter-check', 'q'],
      );
      expect(rows).toEqual([{ job_id: 'adapter-check', status: 'QUEUED' }]);
    } finally {
      await t.rollback();
    }
  });

  it('second enqueue with same singletonKey returns existing job id', async () => {
    await resetDb();
    const first = await enqueue(
      QUEUES.systemPing,
      {},
      { singletonKey: 'single-flight', createdBy: null },
    );
    const second = await enqueue(
      QUEUES.systemPing,
      {},
      { singletonKey: 'single-flight', createdBy: null },
    );
    expect(second).toBe(first);
    expect(await progressRows(first)).toHaveLength(1);
    expect(await progressRows()).toHaveLength(1);
    expect(await pgbossJobs(QUEUES.systemPing)).toHaveLength(1);
    // A different key is independent.
    const other = await enqueue(QUEUES.systemPing, {}, { singletonKey: 'other', createdBy: null });
    expect(other).not.toBe(first);
    await boss.deleteAllJobs(QUEUES.systemPing);
  });
});

describe('worker and progress', () => {
  it('system-ping is processed by the real handler and reaches COMPLETED', async () => {
    await resetDb();
    await registerHandlers(boss);
    try {
      const id = await enqueue(QUEUES.systemPing, {}, { createdBy: null });
      const done = await waitFor(async () => {
        const p = await findJobProgress(id);
        return p?.status === 'COMPLETED' ? p : undefined;
      });
      expect(done).toMatchObject({ progress: 100, result: { pong: true } });
    } finally {
      await boss.offWork(QUEUES.systemPing, { wait: true });
    }
  });

  it('reportProgress sets RUNNING and clamps; completeJob and failJob set the end state', async () => {
    await resetDb();
    const id = await enqueue(QUEUES.systemPing, {}, { createdBy: null });
    await reportProgress(id, 150, 'working');
    expect(await findJobProgress(id)).toMatchObject({
      status: 'RUNNING',
      progress: 100,
      message: 'working',
    });
    await reportProgress(id, -5);
    expect((await findJobProgress(id))?.progress).toBe(0);
    await completeJob(id, { ok: 1 });
    expect(await findJobProgress(id)).toMatchObject({
      status: 'COMPLETED',
      progress: 100,
      result: { ok: 1 },
    });
    await boss.deleteAllJobs(QUEUES.systemPing);
  });

  it('failJob stores a safe message and never the stack or raw error text', async () => {
    await resetDb();
    const id = await enqueue(QUEUES.systemPing, {}, { createdBy: null });
    const err = new Error('relation "secret_table" does not exist');
    await failJob(id, err);
    const failed = await findJobProgress(id);
    expect(failed?.status).toBe('FAILED');
    expect(JSON.stringify(failed)).not.toContain('secret_table');
    expect(JSON.stringify(failed)).not.toContain('at ');
    await failJob(id, new AppError(422, 'VALIDATION_FAILED', 'Bad input'));
    expect((await findJobProgress(id))?.message).toBe('Bad input');
    await boss.deleteAllJobs(QUEUES.systemPing);
  });
});

describe('per-job retry settlement', () => {
  const workOptions = {
    includeMetadata: true,
    perJobResults: true,
    pollingIntervalSeconds: 0.5,
  } as const;

  it('failure is final only on the last retry', async () => {
    await resetDb();
    const queue = 'test-always-fails';
    await boss.createQueue(queue, { retryLimit: 1, retryDelay: 0 });
    await boss.deleteAllJobs(queue);
    const afterAttempt: (Awaited<ReturnType<typeof findJobProgress>> | null)[] = [];
    await boss.work(queue, workOptions, async (jobs) => {
      const results = await runEachJob(jobs, async () => {
        throw new Error('boom');
      });
      // Observed before pg-boss sees the result, so the retry cannot have started yet.
      afterAttempt.push(await findJobProgress(jobs[0]!.id));
      return results;
    });
    try {
      const id = await enqueue(queue, {}, { createdBy: null });
      await waitFor(async () => (await findJobProgress(id))?.status === 'FAILED');
      expect(afterAttempt).toHaveLength(2);
      expect(afterAttempt[0]).toMatchObject({ status: 'QUEUED', message: 'Retrying…' });
      expect(afterAttempt[1]).toMatchObject({ status: 'FAILED' });
      await new Promise((r) => setTimeout(r, 2000));
      expect((await findJobProgress(id))?.status).toBe('FAILED');
      expect(afterAttempt).toHaveLength(2);
    } finally {
      await boss.offWork(queue, { wait: true });
      await boss.deleteAllJobs(queue);
    }
  });

  it('batch settles each job', async () => {
    await resetDb();
    const queue = 'test-batch';
    await boss.createQueue(queue, { retryLimit: 0 });
    await boss.deleteAllJobs(queue);
    const ids: string[] = [];
    for (let n = 0; n < 3; n += 1) ids.push(await enqueue(queue, { n }, { createdBy: null }));
    let batches = 0;
    await boss.work(queue, { ...workOptions, batchSize: 3 }, async (jobs) => {
      batches += 1;
      return runEachJob(jobs, async (job) => {
        if ((job.data as { n: number }).n === 1) throw new Error('second job fails');
        return { n: (job.data as { n: number }).n };
      });
    });
    try {
      const states = async () => {
        const rows = await pgbossJobs(queue);
        return ids.map((id) => rows.find((r) => r.id === id)?.state);
      };
      await waitFor(async () => {
        const s = await states();
        return !s.includes('created') && !s.includes('active') && s;
      });
      expect(batches).toBe(1);
      expect(await states()).toEqual(['completed', 'failed', 'completed']);
      const statuses = await Promise.all(
        ids.map(async (id) => (await findJobProgress(id))?.status),
      );
      expect(statuses).toEqual(['COMPLETED', 'FAILED', 'COMPLETED']);
    } finally {
      await boss.offWork(queue, { wait: true });
      await boss.deleteAllJobs(queue);
    }
  });
});

describe('GET /api/v1/jobs/:id', () => {
  const app = createApp();

  it('is readable by the creator without job:read, by job:read holders, and not by others', async () => {
    await resetDb();
    const creator = await actorWith(['EMPLOYEE']);
    const other = await actorWith(['EMPLOYEE']);
    const staff = await actorWith(['PAYROLL_OFFICER']); // holds job:read
    const id = await enqueue(QUEUES.systemPing, {}, { createdBy: creator.id });

    const own = await call(app, creator, 'GET', `/api/v1/jobs/${id}`);
    expect(own.status).toBe(200);
    expect(own.body).toEqual({
      id,
      queue: 'system-ping',
      status: 'QUEUED',
      progress: 0,
      message: null,
      result: null,
    });

    expect((await call(app, staff, 'GET', `/api/v1/jobs/${id}`)).status).toBe(200);

    const denied = await call(app, other, 'GET', `/api/v1/jobs/${id}`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('FORBIDDEN');
    await boss.deleteAllJobs(QUEUES.systemPing);
  });

  it('canonicalises the id (uppercase works for the creator)', async () => {
    await resetDb();
    const creator = await actorWith(['EMPLOYEE']);
    const id = await enqueue(QUEUES.systemPing, {}, { createdBy: creator.id });
    const res = await call(app, creator, 'GET', `/api/v1/jobs/${id.toUpperCase()}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
    await boss.deleteAllJobs(QUEUES.systemPing);
  });

  it('unknown or malformed ids are 404 and anonymous callers get 401', async () => {
    const actor = await actorWith(['SUPER_ADMIN']);
    const unknown = await call(
      app,
      actor,
      'GET',
      '/api/v1/jobs/01900000-0000-7000-8000-000000000000',
    );
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');
    expect((await call(app, actor, 'GET', '/api/v1/jobs/not-a-uuid')).status).toBe(404);
    expect(
      (await call(app, null, 'GET', '/api/v1/jobs/01900000-0000-7000-8000-000000000000')).status,
    ).toBe(401);
  });
});
