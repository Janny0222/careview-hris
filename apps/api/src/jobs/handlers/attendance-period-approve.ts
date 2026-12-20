import type { JobResult, JobWithMetadata } from 'pg-boss';
import {
  periodApprovalService,
  type PeriodApprovalJob,
  type PeriodApprovalService,
} from '../../modules/attendance/period-approval.service.ts';
import { runEachJob } from '../run-job.ts';

/**
 * The attendance-period-approve queue (F16): processes the period, then approves it in one locked
 * transaction. A blocked approval (open discrepancies, a stale version) completes with its reason
 * in the result; only an unexpected error fails (and retries) the job.
 */
export function createAttendancePeriodApproveHandler(deps?: {
  service?: Pick<PeriodApprovalService, 'runApproval'>;
}) {
  const service = deps?.service ?? periodApprovalService;
  return function attendancePeriodApprove(
    jobs: JobWithMetadata<PeriodApprovalJob>[],
  ): Promise<JobResult[]> {
    return runEachJob(jobs, (job) => service.runApproval(job.data));
  };
}
