import type { TestProject } from 'vitest/node';

/** Migrates the test database once per run, as the migrator role. */
export default async function setup(project: TestProject): Promise<void> {
  // globalSetup runs outside the test workers, so `test.env` is not applied yet and
  // src/config/env.ts (imported by the db layer) would fail to parse. Apply it first.
  for (const [key, value] of Object.entries(project.config.env)) {
    process.env[key] ??= String(value);
  }
  // Optional in src/config/env.ts; the test harness is where they are required.
  for (const key of ['DATABASE_URL_TEST', 'DATABASE_URL_TEST_MIGRATOR']) {
    if (!process.env[key]) throw new Error(`${key} is not set (required by the test harness)`);
  }
  const url = process.env.DATABASE_URL_TEST_MIGRATOR as string;
  const { runMigrations } = await import('../../src/db/migrator.ts');
  await runMigrations(url);
}
