import type { JobResult, JobWithMetadata } from 'pg-boss';
import { reportProgress } from '../progress.ts';
import { runEachJob } from '../run-job.ts';

/** Proves the worker pipeline end to end: reports 50 %, then completes with `{ pong: true }`. */
export function systemPing(jobs: JobWithMetadata<object>[]): Promise<JobResult[]> {
  return runEachJob(jobs, async (job) => {
    await reportProgress(job.id, 50);
    return { pong: true };
  });
}
