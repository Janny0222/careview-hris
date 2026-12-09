import type { JobResult, JobWithMetadata } from 'pg-boss';
import { logger } from '../utils/logger.ts';
import { completeJob, failJob, markRetrying } from './progress.ts';

/**
 * Runs a batch one job at a time and settles each on its own, for a worker registered with
 * `{ includeMetadata: true, perJobResults: true }`. pg-boss would otherwise fail or complete the
 * whole batch together, so one bad job could fail its neighbours or hide behind them.
 *
 * Success completes the progress row. A failure with retries left puts it back to QUEUED
 * (\`markRetrying\`); only the last attempt marks it FAILED, so a final status is never reported
 * early. Returns the per-job results pg-boss uses to complete or retry each job.
 */
export async function runEachJob<T>(
  jobs: JobWithMetadata<T>[],
  run: (job: JobWithMetadata<T>) => Promise<unknown>,
): Promise<JobResult[]> {
  const results: JobResult[] = [];
  for (const job of jobs) {
    try {
      const output = await run(job);
      await completeJob(job.id, output);
      results.push({ id: job.id, status: 'completed' });
    } catch (err) {
      try {
        if (job.retryCount < job.retryLimit) await markRetrying(job.id, err);
        else await failJob(job.id, err);
      } catch (settleErr) {
        // Never let a bookkeeping failure take the rest of the batch down with it.
        logger.error({ err: settleErr, jobId: job.id }, 'could not record job outcome');
      }
      results.push({ id: job.id, status: 'failed', output: { message: 'job failed' } });
    }
  }
  return results;
}
