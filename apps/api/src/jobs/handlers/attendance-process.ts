import type { JobResult, JobWithMetadata } from 'pg-boss';
import type { AttendanceProcessJob } from '../../modules/attendance/recompute.ts';
import { processService, type ProcessService } from '../../modules/attendance/process.service.ts';
import { runEachJob } from '../run-job.ts';

/**
 * The attendance-process queue: runs the engine for up to 50 employees over a date range and
 * upserts their daily records (`processRange`). Locked dates are skipped; per-employee problems
 * (a malformed schedule) are in the result, never a failed job.
 */
export function createAttendanceProcessHandler(deps?: {
  service?: Pick<ProcessService, 'processRange'>;
}) {
  const service = deps?.service ?? processService;
  return function attendanceProcess(
    jobs: JobWithMetadata<AttendanceProcessJob>[],
  ): Promise<JobResult[]> {
    return runEachJob(jobs, async (job) => {
      const { employeeIds, from, to, reason, existingOnlyDates } = job.data;
      const result = await service.processRange({
        employeeIds,
        from,
        to,
        ...(existingOnlyDates && { existingOnlyDates }),
      });
      return { reason, from, to, ...result };
    });
  };
}
