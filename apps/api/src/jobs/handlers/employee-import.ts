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
 * last attempt fails the batch goes back to MAPPED (audited as import.failed). `commit` arrives
 * with Task 9.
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
      if (step !== 'validate') throw new Error(`employee-import step ${step} is not implemented`);
      try {
        const stats = await service.validateBatch(batchId, (pct) => reportProgress(job.id, pct));
        return stats ? { batchId, stats } : { batchId, skipped: true };
      } catch (err) {
        if (job.retryCount >= job.retryLimit) {
          await service.markValidationFailed(batchId, err, job.id);
        }
        throw err;
      }
    });
  };
}
