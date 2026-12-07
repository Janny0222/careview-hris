import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.ts';
import { createSequelize } from '../src/db/sequelize.ts';
import { sequelizeTxAdapter } from '../src/db/tx-adapter.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const appUrl = process.env.DATABASE_URL_TEST as string;

describe('database layer', () => {
  afterAll(async () => {
    await testSequelize.close();
  });

  it('uuidv7() returns a version 7 UUID', async () => {
    const [rows] = await testSequelize.query('SELECT uuidv7()::text AS id');
    const id = (rows[0] as { id: string }).id;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('careview_app cannot create tables in public', async () => {
    const app = createSequelize(appUrl);
    try {
      await expect(app.query('CREATE TABLE x(id int)')).rejects.toThrow(/permission denied/i);
    } finally {
      await app.close();
    }
  });

  it('careview_app gets DML on tables the migrator creates later', async () => {
    const app = createSequelize(appUrl);
    try {
      await testSequelize.query('CREATE TABLE grant_probe(id int)');
      await app.query('INSERT INTO grant_probe VALUES (1)');
      const [rows] = await app.query('SELECT count(*)::int AS n FROM grant_probe');
      expect((rows[0] as { n: number }).n).toBe(1);
    } finally {
      await app.close();
      await testSequelize.query('DROP TABLE IF EXISTS grant_probe');
    }
  });

  it('creates the audit and pgboss schemas and the citext extension', async () => {
    const [schemas] = await testSequelize.query(
      "SELECT schema_name FROM information_schema.schemata WHERE schema_name IN ('audit','pgboss')",
    );
    expect(schemas).toHaveLength(2);
    const [ext] = await testSequelize.query("SELECT 1 FROM pg_extension WHERE extname = 'citext'");
    expect(ext).toHaveLength(1);
  });

  it('careview_app has full access to pgboss', async () => {
    const app = createSequelize(appUrl);
    try {
      await app.query('CREATE TABLE pgboss.probe(id int)');
      await app.query('DROP TABLE pgboss.probe');
    } finally {
      await app.close();
    }
  });

  describe('resetDb', () => {
    beforeEach(async () => {
      await testSequelize.query('DROP TABLE IF EXISTS reset_probe');
      await testSequelize.query('CREATE TABLE reset_probe(id int)');
      await testSequelize.query('INSERT INTO reset_probe VALUES (1)');
    });

    it('truncates public tables but keeps schema_migrations', async () => {
      await resetDb();
      const [probe] = await testSequelize.query('SELECT count(*)::int AS n FROM reset_probe');
      expect((probe[0] as { n: number }).n).toBe(0);
      const [mig] = await testSequelize.query('SELECT count(*)::int AS n FROM schema_migrations');
      expect((mig[0] as { n: number }).n).toBeGreaterThan(0);
      await testSequelize.query('DROP TABLE reset_probe');
    });
  });

  it('sequelizeTxAdapter runs parameterised SQL inside the transaction', async () => {
    await testSequelize.transaction(async (t) => {
      const db = sequelizeTxAdapter(t);
      const res = await db.executeSql('SELECT $1::int + $2::int AS sum', [2, 3]);
      expect(res.rows).toEqual([{ sum: 5 }]);
    });
  });
});

describe('GET /readyz', () => {
  it('returns 200 when the database is reachable', async () => {
    const res = await request(createApp({})).get('/readyz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('returns 503 when the database is unreachable', async () => {
    const broken = createSequelize('postgres://nobody:nothing@127.0.0.1:1/none');
    try {
      const res = await request(createApp({ sequelize: broken })).get('/readyz');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'unavailable' });
    } finally {
      await broken.close();
    }
  });
});
