import type { Job } from 'pg-boss';
import { completeJob, failJob, reportProgress } from '../progress.ts';

/** Proves the worker pipeline end to end: reports 50 %, then completes with `{ pong: true }`. */
export async function systemPing(jobs: Job<object>[]): Promise<void> {
  for (const job of jobs) {
    try {
      await reportProgress(job.id, 50);
      await completeJob(job.id, { pong: true });
    } catch (err) {
      await failJob(job.id, err);
      throw err;
    }
  }
}
