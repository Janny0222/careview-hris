import type { PgBoss } from 'pg-boss';
import { QUEUES } from '../queues.ts';
import { createAttendancePeriodApproveHandler } from './attendance-period-approve.ts';
import { createAttendanceProcessHandler } from './attendance-process.ts';
import { createDtrImportHandler } from './dtr-import.ts';
import { createEmployeeImportHandler } from './employee-import.ts';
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
  await boss.work(
    QUEUES.employeeImport,
    { includeMetadata: true, perJobResults: true },
    createEmployeeImportHandler(),
  );
  await boss.work(
    QUEUES.attendanceProcess,
    { includeMetadata: true, perJobResults: true },
    createAttendanceProcessHandler(),
  );
  await boss.work(
    QUEUES.dtrImport,
    { includeMetadata: true, perJobResults: true },
    createDtrImportHandler(),
  );
  await boss.work(
    QUEUES.attendancePeriodApprove,
    { includeMetadata: true, perJobResults: true },
    createAttendancePeriodApproveHandler(),
  );
}
