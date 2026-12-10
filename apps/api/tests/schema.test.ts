import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, ROLE_CODES } from '@careview/shared';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createMigrator } from '../src/db/migrator.ts';
import { resetDb, testSequelize } from './setup/db.ts';

const migratorUrl = process.env.DATABASE_URL_TEST_MIGRATOR as string;

async function rows<T>(sql: string): Promise<T[]> {
  const [r] = await testSequelize.query(sql);
  return r as T[];
}

describe('identity and platform schema', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await testSequelize.close();
  });

  it('seeds all four roles', async () => {
    const r = await rows<{ code: string }>('SELECT code FROM roles ORDER BY code');
    expect(r.map((x) => x.code).sort()).toEqual([...ROLE_CODES].sort());
  });

  it('keeps seeded roles and permissions after resetDb', async () => {
    const [row] = await rows<{ n: number }>('SELECT count(*)::int AS n FROM permissions');
    expect(row!.n).toBe(Object.keys(PERMISSIONS).length);
  });

  it('SUPER_ADMIN holds every permission key', async () => {
    const r = await rows<{ key: string }>(
      `SELECT p.key FROM role_permissions rp
       JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
       WHERE r.code = 'SUPER_ADMIN'`,
    );
    expect(r.map((x) => x.key).sort()).toEqual(Object.keys(PERMISSIONS).sort());
  });

  it('seeds default permissions for the other roles', async () => {
    for (const code of ROLE_CODES) {
      const r = await rows<{ key: string }>(
        `SELECT p.key FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id JOIN permissions p ON p.id = rp.permission_id
         WHERE r.code = '${code}'`,
      );
      expect(r.map((x) => x.key).sort()).toEqual([...DEFAULT_ROLE_PERMISSIONS[code]].sort());
    }
  });

  it('rejects emails that differ only by case', async () => {
    await testSequelize.query("INSERT INTO users (email, password_hash) VALUES ('Ann@x.test', 'h')");
    await expect(
      testSequelize.query("INSERT INTO users (email, password_hash) VALUES ('ann@X.TEST', 'h')"),
    ).rejects.toMatchObject({ name: "SequelizeUniqueConstraintError" });
  });

  it('rejects an invalid user status', async () => {
    await expect(
      testSequelize.query(
        "INSERT INTO users (email, password_hash, status) VALUES ('s@x.test', 'h', 'BANNED')",
      ),
    ).rejects.toThrow(/check/i);
  });

  it('rejects jobs_progress.progress outside 0-100', async () => {
    await expect(
      testSequelize.query("INSERT INTO jobs_progress (job_id, queue, progress) VALUES ('j1', 'q', 101)"),
    ).rejects.toThrow(/check/i);
    await testSequelize.query("INSERT INTO jobs_progress (job_id, queue, progress) VALUES ('j2', 'q', 100)");
  });

  it('rejects an invalid jobs_progress status', async () => {
    await expect(
      testSequelize.query("INSERT INTO jobs_progress (job_id, queue, status) VALUES ('j3', 'q', 'NOPE')"),
    ).rejects.toThrow(/check/i);
  });

  it('cascades session and recovery-code deletes from users', async () => {
    const [u] = await rows<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ('c@x.test', 'h') RETURNING id",
    );
    await testSequelize.query(
      `INSERT INTO sessions (user_id, refresh_token_hash, family_id, expires_at)
       VALUES ('${u!.id}', 'rt', uuidv7(), now() + interval '1 day')`,
    );
    await testSequelize.query(
      `INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ('${u!.id}', 'c')`,
    );
    await testSequelize.query(`DELETE FROM users WHERE id = '${u!.id}'`);
    const [s] = await rows<{ n: number }>('SELECT count(*)::int AS n FROM sessions');
    const [m] = await rows<{ n: number }>('SELECT count(*)::int AS n FROM mfa_recovery_codes');
    expect(s!.n + m!.n).toBe(0);
  });

  it('rejects a duplicate refresh_token_hash and a duplicate employee_id', async () => {
    const [u] = await rows<{ id: string }>(
      "INSERT INTO users (email, password_hash) VALUES ('d@x.test', 'h') RETURNING id",
    );
    const ins = `INSERT INTO sessions (user_id, refresh_token_hash, family_id, expires_at)
       VALUES ('${u!.id}', 'same', uuidv7(), now() + interval '1 day')`;
    await testSequelize.query(ins);
    await expect(testSequelize.query(ins)).rejects.toMatchObject({ name: "SequelizeUniqueConstraintError" });
    const [emp] = await rows<{ id: string }>(
      `INSERT INTO employees (employee_no, last_name, first_name, company_id, date_hired)
       VALUES ('SCH1', 'Doe', 'Sam', (SELECT id FROM companies LIMIT 1), '2024-01-01') RETURNING id`,
    );
    await testSequelize.query(
      `INSERT INTO users (email, password_hash, employee_id) VALUES ('e1@x.test', 'h', '${emp!.id}')`,
    );
    await expect(
      testSequelize.query(
        `INSERT INTO users (email, password_hash, employee_id) VALUES ('e2@x.test', 'h', '${emp!.id}')`,
      ),
    ).rejects.toMatchObject({ name: "SequelizeUniqueConstraintError" });
  });

  it('careview_app can read and write the new tables', async () => {
    const { createSequelize } = await import('../src/db/sequelize.ts');
    const app = createSequelize(process.env.DATABASE_URL_TEST as string);
    try {
      await app.query("INSERT INTO system_settings (key, value) VALUES ('k', '{\"a\":1}')");
      await app.query("INSERT INTO companies (legal_name) VALUES ('Careview Test Co')");
      const [r] = await app.query('SELECT count(*)::int AS n FROM roles');
      expect((r[0] as { n: number }).n).toBe(ROLE_CODES.length);
    } finally {
      await app.close();
    }
  });

  it('down migrates to empty and up restores the schema and seed', async () => {
    const migrator = createMigrator(migratorUrl);
    try {
      await migrator.down({ to: 0 });
      const gone = await rows<{ tablename: string }>(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'",
      );
      expect(gone).toEqual([]);
      await migrator.up();
      const r = await rows<{ n: number }>('SELECT count(*)::int AS n FROM roles');
      expect(r[0]!.n).toBe(ROLE_CODES.length);
    } finally {
      await migrator.up();
    }
  });
});
