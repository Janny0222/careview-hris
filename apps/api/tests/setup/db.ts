import { createSequelize } from '../../src/db/sequelize.ts';

/** Owner-role connection to the test DB (needed for TRUNCATE and DDL in tests). */
export const testSequelize = createSequelize(process.env.DATABASE_URL_TEST_MIGRATOR as string);

/** Truncates every public table except `schema_migrations`. */
export async function resetDb(): Promise<void> {
  const [rows] = await testSequelize.query(
    "SELECT quote_ident(tablename) AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'",
  );
  const tables = (rows as { t: string }[]).map((r) => `public.${r.t}`);
  if (tables.length === 0) return;
  await testSequelize.query(`TRUNCATE ${tables.join(', ')} RESTART IDENTITY CASCADE`);
}
