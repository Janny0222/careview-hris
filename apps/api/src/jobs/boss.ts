import { PgBoss } from 'pg-boss';
import { logger } from '../utils/logger.ts';

export const PGBOSS_SCHEMA = 'pgboss';

/** pg-boss on the app role's connection. pg-boss installs and migrates its own tables on start. */
export function createBoss(url: string): PgBoss {
  const boss = new PgBoss({
    connectionString: url,
    schema: PGBOSS_SCHEMA,
    // Migration 0001 creates the schema; the app role has no CREATE on the database.
    createSchema: false,
    application_name: 'careview-hris-jobs',
  });
  boss.on('error', (err) => logger.error({ err }, 'pg-boss error'));
  return boss;
}

let current: PgBoss | undefined;

/** The process-wide boss used by `enqueue`. The worker and the API each register theirs once. */
export function setBoss(boss: PgBoss | undefined): void {
  current = boss;
}

export function getBoss(): PgBoss {
  if (!current) throw new Error('pg-boss is not initialised; call setBoss(boss) first');
  return current;
}
