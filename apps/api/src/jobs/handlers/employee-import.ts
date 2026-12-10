import type { JobResult, JobWithMetadata } from 'pg-boss';
import type { StorageDriver } from '../../integrations/storage/index.ts';
import {
  createImportsService,
  importsService,
  type ImportsService,
} from '../../modules/employee-imports/index.ts';
import { reportProgress } from '../progress.ts';
import { runEachJob } from '../run-job.ts';

export interface EmployeeImportData {
  batchId: string;
  step: 'validate' | 'commit';
}

/**
 * The employee-import queue. `validate` stages and checks every row of a MAPPED batch; when its
 * last attempt fails the batch goes back to MAPPED. `commit` writes a CONFIRMED batch in chunks
 * (a retry resumes after the last committed chunk); when its last attempt fails the batch is
 * FAILED. Both failures are audited as import.failed.
 */
export function createEmployeeImportHandler(deps?: {
  storage?: StorageDriver;
  service?: ImportsService;
}) {
  const service =
    deps?.service ??
    (deps?.storage ? createImportsService({ storage: deps.storage }) : importsService);

  return function employeeImport(
    jobs: JobWithMetadata<EmployeeImportData>[],
  ): Promise<JobResult[]> {
    return runEachJob(jobs, async (job) => {
      const { batchId, step } = job.data;
      const progress = (pct: number) => reportProgress(job.id, pct);
      const lastAttempt = job.retryCount >= job.retryLimit;
      if (step === 'commit') {
        try {
          return { batchId, result: await service.commitBatch(batchId, progress) };
        } catch (err) {
          if (lastAttempt) await service.markCommitFailed(batchId, err);
          throw err;
        }
      }
      if (step !== 'validate') throw new Error(`employee-import step ${String(step)} is unknown`);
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
