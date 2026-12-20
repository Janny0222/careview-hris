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
 * attempt fails the batch goes back to MAPPED. `commit` writes a CONFIRMED batch's logs in chunks
 * (a retry resumes after the last committed chunk) and enqueues processing; when its last attempt
 * fails the batch is FAILED. Both failures are audited as dtr.failed.
 */
export function createDtrImportHandler(deps?: {
  storage?: StorageDriver;
  service?: Pick<
    DtrImportsService,
    'validateBatch' | 'markValidationFailed' | 'commitBatch' | 'markCommitFailed'
  >;
}) {
  const service =
    deps?.service ??
    (deps?.storage ? createDtrImportsService({ storage: deps.storage }) : dtrImportsService);

  return function dtrImport(jobs: JobWithMetadata<DtrImportData>[]): Promise<JobResult[]> {
    return runEachJob(jobs, async (job) => {
      const { batchId, step } = job.data;
      const progress = (pct: number) => reportProgress(job.id, pct);
      const lastAttempt = job.retryCount >= job.retryLimit;
      if (step === 'commit') {
        try {
          const stats = await service.commitBatch(batchId, progress);
          return stats ? { batchId, stats } : { batchId, skipped: true };
        } catch (err) {
          if (lastAttempt) await service.markCommitFailed(batchId, err, job.id);
          throw err;
        }
      }
      if (step !== 'validate') throw new Error(`dtr-import step ${String(step)} is not supported`);
      try {
        const stats = await service.validateBatch(batchId, progress);
        return stats ? { batchId, stats } : { batchId, skipped: true };
      } catch (err) {
        if (lastAttempt) await service.markValidationFailed(batchId, err, job.id);
        throw err;
      }
    });
  };
}
