import { afterAll, describe, expect, it } from 'vitest';
import { env } from '../src/config/env.ts';
import { sequelize } from '../src/db/sequelize.ts';
import { getBoss } from '../src/jobs/boss.ts';
import { enqueue } from '../src/jobs/progress.ts';
import { QUEUES } from '../src/jobs/queues.ts';
import { bootstrapApi } from '../src/server.ts';
import { resetDb, testSequelize } from './setup/db.ts';

afterAll(async () => {
  await sequelize.close();
  await testSequelize.close();
});

describe('bootstrapApi', () => {
  it('starts pg-boss, sets it for enqueue and serves requests', async () => {
    await resetDb();
    // NODE_ENV=test makes bootstrapApi connect to DATABASE_URL_TEST, never the dev database.
    const api = await bootstrapApi({ env, port: 0 });
    try {
      expect(() => getBoss()).not.toThrow();
      const id = await enqueue(QUEUES.systemPing, {}, { createdBy: null });
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      const address = api.server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const res = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect(res.status).toBe(200);
    } finally {
      await api.boss.deleteAllJobs(QUEUES.systemPing);
      await api.close();
    }
    expect(() => getBoss()).toThrow();
  });
});
