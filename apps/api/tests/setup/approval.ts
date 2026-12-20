import type { Express } from 'express';
import type { JobWithMetadata } from 'pg-boss';
import { expect } from 'vitest';
import { sequelize } from '../../src/db/sequelize.ts';
import { getBoss } from '../../src/jobs/boss.ts';
import { createAttendancePeriodApproveHandler } from '../../src/jobs/handlers/attendance-period-approve.ts';
import { createAttendanceProcessHandler } from '../../src/jobs/handlers/attendance-process.ts';
import { QUEUES } from '../../src/jobs/queues.ts';
import type { PeriodApprovalJob } from '../../src/modules/attendance/index.ts';
import type { AttendanceProcessJob } from '../../src/modules/attendance/index.ts';
import { call, type Actor } from './actors.ts';

/** Period approval helpers shared by the discrepancy and period-lock tests. */

let seq = 0;

/** An OPEN payroll period through the API. */
export async function createPeriod(
  app: Express,
  actor: Actor,
  startDate: string,
  endDate: string,
): Promise<{ id: string; version: number }> {
  seq += 1;
  const res = await call(app, actor, 'POST', '/api/v1/payroll-periods', {
    code: `TP${seq}-${Date.now() % 100000}`,
    frequency: 'SEMI_MONTHLY',
    startDate,
    endDate,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.record.id, version: res.body.record.version };
}

async function queuedJobs<T>(queue: string): Promise<JobWithMetadata<T>[]> {
  const [rows] = await sequelize.query(
    `SELECT id, data FROM pgboss.job WHERE name = :queue AND state = 'created' ORDER BY created_on`,
    { replacements: { queue } },
  );
  return (rows as { id: string; data: T }[]).map(
    (r) =>
      ({
        id: r.id,
        name: queue,
        data: r.data,
        retryCount: 0,
        retryLimit: 2,
      }) as unknown as JobWithMetadata<T>,
  );
}

/** Runs every queued attendance-process job in-process, then clears the queue. */
export async function drainProcessing(): Promise<void> {
  const jobs = await queuedJobs<AttendanceProcessJob>(QUEUES.attendanceProcess);
  const results = await createAttendanceProcessHandler()(jobs);
  expect(results.every((r) => r.status === 'completed')).toBe(true);
  await getBoss().deleteAllJobs(QUEUES.attendanceProcess);
}

/**
 * `POST /payroll-periods/:id/approve-attendance`, then runs the queued approval job in-process as
 * the worker would, and returns the job's result as `GET /jobs/:id` serves it.
 */
export async function approveViaApi(
  app: Express,
  actor: Actor,
  periodId: string,
  body: Record<string, unknown>,
): Promise<{ jobId: string; status: string; result: Record<string, unknown> }> {
  const res = await call(
    app,
    actor,
    'POST',
    `/api/v1/payroll-periods/${periodId}/approve-attendance`,
    body,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const jobId = res.body.jobId as string;
  const jobs = (await queuedJobs<PeriodApprovalJob>(QUEUES.attendancePeriodApprove)).filter(
    (j) => j.id === jobId,
  );
  expect(jobs).toHaveLength(1);
  await createAttendancePeriodApproveHandler()(jobs);
  await getBoss().deleteAllJobs(QUEUES.attendancePeriodApprove);
  const job = await call(app, actor, 'GET', `/api/v1/jobs/${jobId}`);
  expect(job.status).toBe(200);
  return { jobId, status: job.body.status, result: job.body.result };
}

/** The period's current version, as the API lists it. */
export async function periodOf(
  app: Express,
  actor: Actor,
  id: string,
): Promise<{ id: string; version: number; attendanceStatus: string; approvedBy: string | null }> {
  const res = await call(app, actor, 'GET', '/api/v1/payroll-periods');
  expect(res.status).toBe(200);
  return (
    res.body.data as {
      id: string;
      version: number;
      attendanceStatus: string;
      approvedBy: string | null;
    }[]
  ).find((p) => p.id === id)!;
}
