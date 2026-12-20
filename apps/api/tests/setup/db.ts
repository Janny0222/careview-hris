import { up as seedCompanySettings } from '../../src/db/migrations/0009-seed-company-settings.ts';
import { seedAttendanceConfig } from '../../src/db/migrations/0020-holidays-policies.ts';
import { up as seedPhase3Settings } from '../../src/db/migrations/0011-phase3-permissions-settings.ts';
import { createSequelize } from '../../src/db/sequelize.ts';

/** Owner-role connection to the test DB (needed for TRUNCATE and DDL in tests). */
export const testSequelize = createSequelize(process.env.DATABASE_URL_TEST_MIGRATOR as string);

/**
 * Tables populated by migrations. resetDb leaves them intact so later tests can rely on the
 * seeded roles and permissions without re-seeding.
 */
const KEEP_TABLES = [
  'schema_migrations',
  'roles',
  'permissions',
  'role_permissions',
  'companies',
  'system_settings',
  'employment_types',
  'attendance_policies',
  'holiday_pay_rules',
];

/** Settings migrations, in order: the single source for what a fresh database holds. */
const SETTINGS_MIGRATIONS = [seedCompanySettings, seedPhase3Settings];

/**
 * Puts the company and every seeded setting back to their migrated state (tests that edit them
 * call this so later files still find the rows). Replays each settings migration's `up`.
 */
export async function resetSettings(): Promise<void> {
  await testSequelize.query('DELETE FROM companies');
  await testSequelize.query('DELETE FROM system_settings');
  for (const up of SETTINGS_MIGRATIONS) {
    await up({ context: testSequelize.getQueryInterface() });
  }
}

/**
 * Restores the migrated attendance configuration: the seeded active policy v1 and the seeded
 * DRAFT holiday pay rule. Every other policy version and pay rule is deleted. Tests that write
 * these tables call it (they are kept across `resetDb`).
 */
export async function resetAttendanceConfig(): Promise<void> {
  await testSequelize.query('DELETE FROM attendance_policies');
  await testSequelize.query('DELETE FROM holiday_pay_rules');
  await seedAttendanceConfig(testSequelize.getQueryInterface());
}

/** Truncates every public table except `schema_migrations` and the migration-seeded tables. */
export async function resetDb(): Promise<void> {
  const [rows] = await testSequelize.query(
    "SELECT quote_ident(tablename) AS t, tablename AS raw FROM pg_tables WHERE schemaname = 'public'",
  );
  const tables = (rows as { t: string; raw: string }[])
    .filter((r) => !KEEP_TABLES.includes(r.raw))
    .map((r) => `public.${r.t}`);
  if (tables.length > 0) {
    await testSequelize.query(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
  }
  // The owner keeps TRUNCATE (only the app role is revoked); the append-only trigger is
  // row-level for UPDATE/DELETE, so it does not block this.
  await testSequelize.query('TRUNCATE audit.audit_logs RESTART IDENTITY');
}
