import { instantToManila, toSecond, type IgnoredLog } from '@careview/payroll-engine';
import type {
  ListAttendanceRecordsQuery,
  ManualLogsInput,
  OwnAttendanceQuery,
  ProcessAttendanceInput,
} from '@careview/validation';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { logger } from '../../utils/logger.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { employeesRepository } from '../employees/employees.repository.ts';
import { periodsService } from '../payroll-periods/index.ts';
import type {
  AttendanceRecordDetailDto,
  AttendanceRecordDto,
  ProcessResult,
} from './attendance.models.ts';
import { attendanceRepository, type AttendanceRepository } from './attendance.repository.ts';
import { processService, type ProcessService } from './process.service.ts';
import { enqueueProcessJobs } from './recompute.ts';
import { addDays } from '../schedules/resolve-shift.ts';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

/** A manual log time as an instant: wall times without an offset are Asia/Manila. */
function toInstant(at: string): { instant: string; local: string } {
  const hasOffset = /(Z|[+-]\d{2}:?\d{2})$/i.test(at);
  const local = hasOffset ? instantToManila(at) : at.replace(/\.\d+$/, '');
  const full = local.length === 16 ? `${local}:00` : local.slice(0, 19);
  try {
    toSecond(full);
  } catch {
    throw new AppError(400, 'VALIDATION_FAILED', 'A log time is not a valid date and time', {
      field: 'logs',
    });
  }
  return { instant: `${full}+08:00`, local: full };
}

const dbCode = (err: unknown): string | undefined => {
  const e = err as {
    parent?: { code?: string; constraint?: string };
    original?: { code?: string };
  };
  return e.parent?.code ?? e.original?.code;
};
const dbConstraint = (err: unknown): string | undefined =>
  (err as { parent?: { constraint?: string } }).parent?.constraint;

export function createAttendanceService(
  deps: {
    repo?: AttendanceRepository;
    process?: ProcessService;
    audit?: AuditService;
    periods?: Pick<typeof periodsService, 'assertUnlocked' | 'lockedDates'>;
  } = {},
) {
  const repo = deps.repo ?? attendanceRepository;
  const processor = deps.process ?? processService;
  const audit = deps.audit ?? auditService;
  const periods = deps.periods ?? periodsService;

  return {
    async listRecords(q: ListAttendanceRecordsQuery) {
      const { rows, total } = await repo.listRecords(q);
      return { data: rows, meta: { page: q.page, pageSize: q.pageSize, total } };
    },

    /** The record with the logs it used and ignored, its adjustments and its resolution. */
    async recordDetail(employeeId: string, workDate: string): Promise<AttendanceRecordDetailDto> {
      const record = await repo.findRecord(employeeId, workDate);
      if (!record) throw notFound('Attendance record');
      const { logIds, ignored } = record.computedFrom;
      const reasons = new Map<string, IgnoredLog['reason']>(
        ignored.map((i) => [i.logId, i.reason]),
      );
      const logs = await repo.logsByIds([...logIds, ...reasons.keys()]);
      const used = new Set(logIds);
      return {
        record,
        usedLogs: logs.filter((l) => used.has(l.id)),
        ignoredLogs: logs
          .filter((l) => reasons.has(l.id))
          .map((l) => ({ ...l, ignoredReason: reasons.get(l.id)! })),
        adjustments: await repo.adjustments(employeeId, workDate),
        resolution: await repo.resolution(employeeId, workDate),
      };
    },

    /** The signed-in employee's own records; the employee comes from the session only. */
    async ownRecords(userId: string, q: OwnAttendanceQuery): Promise<AttendanceRecordDto[]> {
      const employeeId = await employeesRepository.employeeIdOfUser(userId);
      if (!employeeId) throw notFound('Employee record');
      return repo.ownRecords(employeeId, q.from, q.to);
    },

    /**
     * Enqueues processing of `[from, to]` (F29): a range that is entirely locked is
     * `409 PERIOD_LOCKED`; locked dates of a partly locked range are skipped by the jobs and
     * reported here.
     */
    async process(
      input: ProcessAttendanceInput,
      actorId: string,
    ): Promise<{ jobIds: string[]; lockedDates: string[] }> {
      const locked = [...(await periods.lockedDates(input.from, input.to))].sort();
      let days = 0;
      for (let d = input.from; d <= input.to; d = addDays(d, 1)) days += 1;
      if (locked.length === days) {
        throw new AppError(
          409,
          'PERIOD_LOCKED',
          'Every date in the range is in a payroll period whose attendance is approved',
          { dates: locked },
        );
      }
      const ids = input.employeeIds ?? (await repo.employeesForRange(input.from, input.to));
      const jobIds = await enqueueProcessJobs(
        ids,
        input.from,
        input.to,
        'attendance.process',
        actorId,
      );
      return { jobIds, lockedDates: locked };
    },

    /**
     * Adds MANUAL logs for one work date with one adjustment row per log and an
     * `attendance.manual_entry` audit row, all in one transaction; then processes that day.
     * A locked date is `409 PERIOD_LOCKED`; a log already stored is `409 LOG_EXISTS` (F27).
     */
    async manualEntry(
      input: ManualLogsInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{
      logIds: string[];
      record: AttendanceRecordDto | null;
      /** Null when the synchronous recompute failed and a job was queued instead. */
      process: ProcessResult | null;
    }> {
      const { employeeId, workDate, reason } = input;
      const logs = input.logs.map((l) => ({ ...toInstant(l.at), type: l.type }));
      const nextDay = addDays(workDate, 1);
      for (const l of logs) {
        const date = l.local.slice(0, 10);
        if (date !== workDate && date !== nextDay) {
          throw new AppError(
            400,
            'VALIDATION_FAILED',
            'Each log must be on the work date or the day after',
            {
              field: 'logs',
            },
          );
        }
      }
      let logIds: string[];
      try {
        logIds = await sequelize.transaction(async (t) => {
          const employeeNo = await repo.employeeNo(employeeId, t);
          if (!employeeNo) throw notFound('Employee');
          // The work date and every day a log falls on (a next-day log may belong to D+1).
          await periods.assertUnlocked([workDate, ...logs.map((l) => l.local.slice(0, 10))], t);
          const inserted: { id: string; at: string; type: 'IN' | 'OUT' }[] = [];
          for (const l of logs) {
            const row = await repo.insertManualLog(
              {
                employeeId,
                employeeNo,
                loggedAt: l.instant,
                logType: l.type,
                enteredBy: actorId,
                reason,
              },
              t,
            );
            inserted.push({ ...row, type: l.type });
            await repo.insertAdjustment(
              {
                employeeId,
                workDate,
                field: 'log',
                oldValue: null,
                newValue: { logId: row.id, at: row.at, type: l.type, source: 'MANUAL' },
                reason,
                source: 'MANUAL',
                refId: null,
                actorId,
              },
              t,
            );
          }
          await audit.record(
            {
              action: 'attendance.manual_entry',
              resourceType: 'attendance_day',
              resourceId: employeeId,
              actorUserId: actorId,
              actorIp: meta.ip,
              correlationId: meta.correlationId,
              reason,
              after: { employeeId, workDate, logs: inserted },
            },
            { transaction: t },
          );
          return inserted.map((l) => l.id);
        });
      } catch (err) {
        if (dbCode(err) === '23505' && dbConstraint(err) === 'raw_attendance_logs_idem_uq') {
          throw new AppError(409, 'LOG_EXISTS', 'A log with that time and type is already stored');
        }
        throw err;
      }
      // After the commit: recompute from the stored logs in this request (serialised with any
      // running job by processRange's advisory lock). D+1 too when a log falls on it; an
      // unchanged D+1 is a hash no-op. If that fails the logs are stored, so a job takes over.
      const to = logs.some((l) => l.local.slice(0, 10) === nextDay) ? nextDay : workDate;
      let process: ProcessResult | null = null;
      try {
        process = await processor.processRange({ employeeIds: [employeeId], from: workDate, to });
      } catch (err) {
        logger.error(
          { err, employeeId, workDate },
          'manual entry recompute failed; enqueued instead',
        );
        await enqueueProcessJobs([employeeId], workDate, to, 'attendance.manual_entry', actorId);
      }
      return { logIds, record: await repo.findRecord(employeeId, workDate), process };
    },
  };
}
export type AttendanceService = ReturnType<typeof createAttendanceService>;
export const attendanceService = createAttendanceService();
