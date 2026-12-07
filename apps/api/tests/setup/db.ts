import { createSequelize } from '../../src/db/sequelize.ts';

/** Owner-role connection to the test DB (needed for TRUNCATE and DDL in tests). */
export const testSequelize = createSequelize(process.env.DATABASE_URL_TEST_MIGRATOR as string);

/**
 * Tables populated by migrations. resetDb leaves them intact so later tests can rely on the
 * seeded roles and permissions without re-seeding.
 */
const KEEP_TABLES = ['schema_migrations', 'roles', 'permissions', 'role_permissions'];

/** Truncates every public table except `schema_migrations` and the migration-seeded tables. */
export async function resetDb(): Promise<void> {
  const [rows] = await testSequelize.query(
    "SELECT quote_ident(tablename) AS t, tablename AS raw FROM pg_tables WHERE schemaname = 'public'",
  );
  const tables = (rows as { t: string; raw: string }[])
    .filter((r) => !KEEP_TABLES.includes(r.raw))
    .map((r) => `public.${r.t}`);
  if (tables.length === 0) return;
  await testSequelize.query(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
}
