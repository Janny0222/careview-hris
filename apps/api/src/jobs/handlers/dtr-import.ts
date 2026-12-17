import type { JobResult, JobWithMetadata } from 'pg-boss';
import type { StorageDriver } from '../../integrations/storage/index.ts';
import {
  createDtrImportsService,
  dtrImportsService,
  type DtrImportsService,
} from '../../modules/attendance-imports/index.ts';
import { reportProgress } from '../progress.ts';
import { runEachJob } from '../run-job.ts';

export interface DtrImportData {
  batchId: string;
  step: 'validate' | 'commit';
}

/**
 * The dtr-import queue. `validate` checks and stages every row of a MAPPED batch; when its last
 * attempt fails the batch goes back to MAPPED (audited as dtr.failed). The `commit` step arrives
 * with the commit API (Task 9); until then such a job fails.
 */
export function createDtrImportHandler(deps?: {
  storage?: StorageDriver;
  service?: Pick<DtrImportsService, 'validateBatch' | 'markValidationFailed'>;
}) {
  const service =
    deps?.service ??
    (deps?.storage ? createDtrImportsService({ storage: deps.storage }) : dtrImportsService);

  return function dtrImport(jobs: JobWithMetadata<DtrImportData>[]): Promise<JobResult[]> {
    return runEachJob(jobs, async (job) => {
      const { batchId, step } = job.data;
      if (step !== 'validate') throw new Error(`dtr-import step ${String(step)} is not supported`);
      const lastAttempt = job.retryCount >= job.retryLimit;
      try {
        const stats = await service.validateBatch(batchId, (pct) => reportProgress(job.id, pct));
        return stats ? { batchId, stats } : { batchId, skipped: true };
      } catch (err) {
        if (lastAttempt) await service.markValidationFailed(batchId, err, job.id);
        throw err;
      }
    });
  };
}
