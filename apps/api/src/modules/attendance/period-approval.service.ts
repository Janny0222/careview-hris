import { UNMATCHED_LOG_KIND, type DiscrepancyCounts } from '@careview/shared';
import type { ApproveAttendanceInput, ReopenAttendanceInput } from '@careview/validation';
import type { ProcessResult } from './attendance.models.ts';
import { sequelize } from '../../db/sequelize.ts';
import { enqueue } from '../../jobs/progress.ts';
import { QUEUES } from '../../jobs/queues.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { PeriodDto } from '../payroll-periods/index.ts';
import {
  periodsRepository,
  type PeriodsRepository,
} from '../payroll-periods/periods.repository.ts';
import { attendanceRepository, type AttendanceRepository } from './attendance.repository.ts';
import { discrepanciesService, type DiscrepanciesService } from './discrepancies.service.ts';
import { processService, type ProcessService } from './process.service.ts';
import { attendanceRecompute } from './recompute.ts';

/** Payload of one `attendance-period-approve` job (singletonKey = the period id). */
export interface PeriodApprovalJob {
  periodId: string;
  version: number;
  acceptUnmatched: boolean;
  reason: string | null;
  actorId: string;
  actorIp: string | null;
  correlationId: string;
}

/** The job result: approved, or why not (the period stays OPEN). */
export type PeriodApprovalResult =
  | { approved: true; period: PeriodDto; recordsApproved: number; counts: DiscrepancyCounts }
  | { approved: false; code: 'OPEN_DISCREPANCIES'; counts: DiscrepancyCounts }
  | { approved: false; code: 'PROCESSING_ERRORS'; errors: ProcessResult['errors'] }
  | { approved: false; code: 'VERSION_CONFLICT' | 'ALREADY_APPROVED' | 'NOT_FOUND' };

/**
 * How many times the job re-processes when records changed between its processing pass and its
 * locked check (an import commit, schedule or holiday change whose recompute had not run yet).
 */
export const APPROVAL_ATTEMPTS = 3;

const notFound = () => new AppError(404, 'NOT_FOUND', 'Payroll period not found');

/**
 * Period attendance approval and reopening (Decision 2). Approval locks the period's dates for
 * every attendance writer, so it must never interleave with one:
 * 1. `processRange` over the whole period in its normal chunked transactions (employee advisory
 *    locks, then the periods FOR SHARE), so every record is current;
 * 2. one transaction: the period FOR UPDATE (it waits for every writer holding FOR SHARE on it;
 *    a writer arriving later waits for it, then sees APPROVED and answers 409 PERIOD_LOCKED),
 *    re-check of the version, proof that no record would change (`pendingChanges`; else step 1
 *    runs again) and that no day lacks a record for want of an attendance policy
 *    (`PROCESSING_ERRORS`), the open discrepancies and the unmatched logs, then APPROVED, every record
 *    `approved = true` and the audit entry.
 * Step 2 takes no employee advisory locks, so it cannot form a lock cycle with a writer (which
 * takes those first, then FOR SHARE).
 */
export function createPeriodApprovalService(
  deps: {
    periods?: PeriodsRepository;
    repo?: AttendanceRepository;
    process?: Pick<ProcessService, 'processRange' | 'pendingChanges'>;
    discrepancies?: Pick<DiscrepanciesService, 'counts' | 'hasOpenRecords'>;
    audit?: AuditService;
  } = {},
) {
  const periods = deps.periods ?? periodsRepository;
  const repo = deps.repo ?? attendanceRepository;
  const processor = deps.process ?? processService;
  const discrepancies = deps.discrepancies ?? discrepanciesService;
  const audit = deps.audit ?? auditService;

  /** Step 2. `'STALE'` when a record would still change: the caller processes again. */
  function approveLocked(
    job: PeriodApprovalJob,
    range: { from: string; to: string },
  ): Promise<PeriodApprovalResult | 'STALE'> {
    return sequelize.transaction(async (t) => {
      const before = await periods.lock(job.periodId, t);
      if (!before) return { approved: false, code: 'NOT_FOUND' };
      if (before.attendanceStatus === 'APPROVED')
        return { approved: false, code: 'ALREADY_APPROVED' };
      if (before.version !== job.version) return { approved: false, code: 'VERSION_CONFLICT' };
      const pending = await processor.pendingChanges(range, t);
      if (pending.changes > 0) return 'STALE';
      // A day processing cannot settle gets no record at all (no attendance policy in force), so
      // it is in no discrepancy count: approving would lock a period with missing records.
      const errors = pending.errors.filter((e) => e.code === 'NO_ACTIVE_POLICY');
      if (errors.length > 0) return { approved: false, code: 'PROCESSING_ERRORS', errors };
      const counts = await discrepancies.counts(range, t);
      const unmatchedBlock = counts[UNMATCHED_LOG_KIND] > 0 && !job.acceptUnmatched;
      if (discrepancies.hasOpenRecords(counts) || unmatchedBlock) {
        return { approved: false, code: 'OPEN_DISCREPANCIES', counts };
      }
      const after = await periods.setAttendanceStatus(job.periodId, 'APPROVED', job.actorId, t);
      const recordsApproved = await repo.setRecordsApproved(range.from, range.to, true, t);
      await audit.record(
        {
          action: 'payroll_period.attendance_approved',
          resourceType: 'payroll_period',
          resourceId: job.periodId,
          actorUserId: job.actorId,
          ...(job.actorIp !== null && { actorIp: job.actorIp }),
          correlationId: job.correlationId,
          ...(job.reason !== null && { reason: job.reason }),
          before,
          after: {
            ...after,
            recordsApproved,
            acceptedUnmatchedLogs: job.acceptUnmatched ? counts[UNMATCHED_LOG_KIND] : 0,
          },
        },
        { transaction: t },
      );
      return { approved: true, period: after, recordsApproved, counts };
    });
  }

  return {
    /**
     * Starts the approval job (`202 { jobId }`). `404` for an unknown period, `409 INVALID_STATE`
     * when it is already approved, `409 VERSION_CONFLICT` on a stale version (all re-checked by
     * the job). While a job for the period is queued, its id is returned instead of a new one.
     */
    async requestApproval(
      periodId: string,
      input: ApproveAttendanceInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{ jobId: string }> {
      const period = await periods.get(periodId);
      if (!period) throw notFound();
      if (period.attendanceStatus === 'APPROVED') {
        throw new AppError(409, 'INVALID_STATE', 'The period attendance is already approved');
      }
      if (period.version !== input.version) {
        throw new AppError(
          409,
          'VERSION_CONFLICT',
          'The record was changed by someone else; reload and try again',
        );
      }
      const data: PeriodApprovalJob = {
        periodId,
        version: input.version,
        acceptUnmatched: input.acceptUnmatched ?? false,
        reason: input.reason ?? null,
        actorId,
        actorIp: meta.ip ?? null,
        correlationId: meta.correlationId,
      };
      const jobId = await enqueue(QUEUES.attendancePeriodApprove, data, {
        singletonKey: periodId,
        createdBy: actorId,
      });
      return { jobId };
    },

    /** The job: see the service comment. Throws `RECORDS_CHANGING` (retried) if never settled. */
    async runApproval(job: PeriodApprovalJob): Promise<PeriodApprovalResult> {
      const period = await periods.get(job.periodId);
      if (!period) return { approved: false, code: 'NOT_FOUND' };
      const range = { from: period.startDate, to: period.endDate };
      for (let attempt = 1; attempt <= APPROVAL_ATTEMPTS; attempt += 1) {
        await processor.processRange(range);
        const outcome = await approveLocked(job, range);
        if (outcome !== 'STALE') return outcome;
      }
      throw new AppError(
        409,
        'RECORDS_CHANGING',
        'Attendance in the period kept changing during approval; try again',
      );
    },

    /**
     * APPROVED → OPEN with a reason: records `approved = false`, audited, and the period's
     * records are re-processed (changes made while it was locked were skipped).
     */
    async reopen(
      periodId: string,
      input: ReopenAttendanceInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PeriodDto> {
      return sequelize.transaction(async (t) => {
        const before = await periods.lock(periodId, t);
        if (!before) throw notFound();
        if (before.attendanceStatus !== 'APPROVED') {
          throw new AppError(409, 'INVALID_STATE', 'The period attendance is not approved');
        }
        const after = await periods.setAttendanceStatus(periodId, 'OPEN', actorId, t);
        const recordsReopened = await repo.setRecordsApproved(
          before.startDate,
          before.endDate,
          false,
          t,
        );
        await audit.record(
          {
            action: 'payroll_period.attendance_reopened',
            resourceType: 'payroll_period',
            resourceId: periodId,
            actorUserId: actorId,
            ...(meta.ip !== undefined && { actorIp: meta.ip }),
            correlationId: meta.correlationId,
            reason: input.reason,
            before,
            after: { ...after, recordsReopened },
          },
          { transaction: t },
        );
        await attendanceRecompute.enqueueForWindow(
          {
            from: before.startDate,
            to: before.endDate,
            allEmployees: true,
            reason: 'payroll_period.attendance_reopened',
          },
          t,
        );
        return after;
      });
    },
  };
}
export type PeriodApprovalService = ReturnType<typeof createPeriodApprovalService>;
export const periodApprovalService = createPeriodApprovalService();
