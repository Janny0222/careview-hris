import type { PgBoss } from 'pg-boss';
import { QUEUES } from '../queues.ts';
import { createFileScanHandler } from './file-scan.ts';
import { systemPing } from './system-ping.ts';

/** Registers every queue's handler. Later phases add theirs here. */
export async function registerHandlers(boss: PgBoss): Promise<void> {
  await boss.work(QUEUES.systemPing, { includeMetadata: true, perJobResults: true }, systemPing);
  await boss.work(
    QUEUES.fileScan,
    { includeMetadata: true, perJobResults: true },
    createFileScanHandler(),
  );
}
