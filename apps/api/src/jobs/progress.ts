import type { Transaction } from 'sequelize';
import { sequelizeTxAdapter } from '../db/tx-adapter.ts';
import { sequelize } from '../db/sequelize.ts';
import { JobProgress } from '../modules/settings/settings.models.ts';
import { AppError } from '../utils/app-error.ts';
import { logger } from '../utils/logger.ts';
import { getBoss, PGBOSS_SCHEMA } from './boss.ts';

export interface EnqueueOptions {
  /** Enqueue inside the caller's transaction: rolled back together with the caller's writes. */
  transaction?: Transaction;
  /** Single-flight key: while a job with this key is queued or active, its id is returned. */
  singletonKey?: string;
  createdBy: string | null;
}

/**
 * Sends a job and records its QUEUED progress row in one transaction. Without `transaction` a
 * Sequelize transaction of its own covers both, so the two always commit or roll back together.
 * With a singletonKey on an `exclusive` queue, an already queued or active job's id is returned
 * and no new row is inserted. On a `stately` queue only a queued job blocks a new one (preferred
 * here); while one runs, a second is queued.
 */
export async function enqueue(name: string, data: object, opts: EnqueueOptions): Promise<string> {
  if (opts.transaction) return enqueueIn(opts.transaction, name, data, opts);
  return sequelize.transaction((t) => enqueueIn(t, name, data, opts));
}

async function enqueueIn(
  t: Transaction,
  name: string,
  data: object,
  opts: EnqueueOptions,
): Promise<string> {
  const db = sequelizeTxAdapter(t);
  const boss = getBoss();
  const key = opts.singletonKey;
  const sendOptions = { db, ...(key !== undefined ? { singletonKey: key } : {}) };
  // A conflicting job can finish between the failed send and the lookup, so try again.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const id = await boss.send(name, data, sendOptions);
    if (id) {
      await JobProgress.create(
        { jobId: id, queue: name, status: 'QUEUED', progress: 0, createdBy: opts.createdBy },
        { transaction: t },
      );
      return id;
    }
    if (key === undefined) throw new Error(`pg-boss did not accept a job for queue ${name}`);
    const { rows } = await db.executeSql(
      `SELECT id FROM ${PGBOSS_SCHEMA}.job
        WHERE name = $1 AND singleton_key = $2 AND state IN ('created','retry','active')
        ORDER BY (state = 'active'), created_on LIMIT 1`,
      [name, key],
    );
    const existing = (rows[0] as { id?: string } | undefined)?.id;
    if (existing) return existing;
  }
  throw new Error(`could not enqueue or find a job for ${name} with singletonKey ${key}`);
}

const clampPct = (pct: number): number => Math.min(100, Math.max(0, Math.round(pct)));

/** Marks the job RUNNING with the given percentage (clamped to 0-100). */
export async function reportProgress(jobId: string, pct: number, message?: string): Promise<void> {
  await JobProgress.update(
    { status: 'RUNNING', progress: clampPct(pct), ...(message !== undefined ? { message } : {}) },
    { where: { jobId } },
  );
}

export async function completeJob(jobId: string, result: unknown): Promise<void> {
  await JobProgress.update(
    { status: 'COMPLETED', progress: 100, result: (result ?? null) as object },
    { where: { jobId } },
  );
}

/**
 * Marks the job FAILED. Only a safe message is stored for users (an AppError's own message, else
 * a generic one); the error itself, with its stack, goes to the log only.
 */
export async function failJob(jobId: string, err: unknown): Promise<void> {
  logger.error({ err, jobId }, 'background job failed');
  const message = err instanceof AppError ? err.message : 'The job failed. Please try again.';
  await JobProgress.update({ status: 'FAILED', message }, { where: { jobId } });
}

/**
 * Records that an attempt failed and pg-boss will run the job again: back to QUEUED, never FAILED,
 * so a client polling the job does not see a final failure that a retry may still turn around.
 * The error goes to the log only.
 */
export async function markRetrying(jobId: string, err: unknown): Promise<void> {
  logger.warn({ err, jobId }, 'background job attempt failed; will retry');
  await JobProgress.update({ status: 'QUEUED', message: 'Retrying…' }, { where: { jobId } });
}

export interface JobProgressDto {
  id: string;
  queue: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  progress: number;
  message: string | null;
  result: unknown;
  createdBy: string | null;
}

export async function findJobProgress(jobId: string): Promise<JobProgressDto | null> {
  const row = await JobProgress.findByPk(jobId);
  if (!row) return null;
  return {
    id: row.jobId,
    queue: row.queue,
    status: row.status,
    progress: row.progress,
    message: row.message ?? null,
    result: row.result ?? null,
    createdBy: row.createdBy ?? null,
  };
}
