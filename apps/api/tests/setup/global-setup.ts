import type { TestProject } from 'vitest/node';

/** Migrates the test database once per run, as the migrator role. */
export default async function setup(project: TestProject): Promise<void> {
  // globalSetup runs outside the test workers, so `test.env` is not applied yet and
  // src/config/env.ts (imported by the db layer) would fail to parse. Apply it first.
  for (const [key, value] of Object.entries(project.config.env)) {
    process.env[key] ??= String(value);
  }
  const url = process.env.DATABASE_URL_TEST_MIGRATOR;
  if (!url) throw new Error('DATABASE_URL_TEST_MIGRATOR is not set');
  const { runMigrations } = await import('../../src/db/migrator.ts');
  await runMigrations(url);
}
