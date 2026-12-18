import { DTR_SUPERSEDED_VOID_PREFIX } from '@careview/shared';
import type { CreateLogVoidInput, CreateResolutionInput } from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { periodsService } from '../payroll-periods/index.ts';
import { addDays } from '../schedules/resolve-shift.ts';
import type { AttendanceRecordDto, ProcessResult } from './attendance.models.ts';
import {
  attendanceRepository,
  type AttendanceRepository,
  type LogVoidDto,
  type ResolutionRow,
} from './attendance.repository.ts';
import { aroundDay, processService, type ProcessService } from './process.service.ts';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

const isSupersedeVoid = (reason: string | null) =>
  reason !== null && reason.toLowerCase().startsWith(DTR_SUPERSEDED_VOID_PREFIX);

const resolutionValue = (r: ResolutionRow) => ({ id: r.id, kind: r.kind, reason: r.reason });

/**
 * Day resolutions and log voids (Decision 4). Every write runs in one transaction that takes the
 * employee's advisory lock, then the locking form of the period check (`409 PERIOD_LOCKED` on an
 * approved date), writes the row, an `attendance_adjustments` row and an audit entry, and
 * recomputes the day through `processRange` in the same transaction.
 */
export function createResolutionsService(
  deps: {
    repo?: AttendanceRepository;
    process?: Pick<ProcessService, 'processRange'>;
    audit?: AuditService;
    periods?: Pick<typeof periodsService, 'assertUnlocked'>;
  } = {},
) {
  const repo = deps.repo ?? attendanceRepository;
  const processor = deps.process ?? processService;
  const audit = deps.audit ?? auditService;
  const periods = deps.periods ?? periodsService;

  /** The day and its neighbours (where they have a record): attribution crosses midnight. */
  const recompute = (employeeId: string, workDate: string, t: Transaction) =>
    processor.processRange(aroundDay(employeeId, workDate), t);

  function record(
    action:
      | 'attendance.resolved'
      | 'attendance.resolution_deleted'
      | 'attendance.log_voided'
      | 'attendance.log_unvoided',
    resource: { type: 'attendance_resolution' | 'attendance_log'; id: string },
    actorId: string,
    meta: RequestMeta,
    reason: string,
    change: { before?: unknown; after?: unknown },
    t: Transaction,
  ) {
    return audit.record(
      {
        action,
        resourceType: resource.type,
        resourceId: resource.id,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        reason,
        ...(change.before !== undefined && { before: change.before }),
        ...(change.after !== undefined && { after: change.after }),
      },
      { transaction: t },
    );
  }

  /**
   * The day a log counts on: the work date of the record that used or ignored it (an overnight
   * OUT belongs to the day before), else its own Manila date. Both dates must be unlocked.
   */
  async function lockLogDay(
    log: { id: string; employeeId: string; at: string },
    t: Transaction,
  ): Promise<string> {
    const logDate = log.at.slice(0, 10);
    const workDate =
      (await repo.workDateOfLog(
        log.employeeId,
        log.id,
        addDays(logDate, -1),
        addDays(logDate, 1),
        t,
      )) ?? logDate;
    await periods.assertUnlocked([logDate, workDate], t);
    return workDate;
  }

  /** A log that exists and belongs to an employee (an unmatched log cannot be voided). */
  async function matchedLog(logId: string) {
    const log = await repo.logWithVoid(logId);
    if (!log) throw notFound('Log');
    if (log.employeeId === null) {
      throw new AppError(
        409,
        'INVALID_STATE',
        'The log is not linked to an employee; link it before voiding',
      );
    }
    return { ...log, employeeId: log.employeeId };
  }

  return {
    /**
     * Resolves a day that has a record (`404` otherwise). One resolution per day: another one is
     * `409 RESOLUTION_EXISTS` unless `replace` is true, which deletes it and audits the change
     * with before and after.
     */
    async create(
      input: CreateResolutionInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{
      resolution: ResolutionRow;
      record: AttendanceRecordDto | null;
      process: ProcessResult;
    }> {
      const { employeeId, workDate, kind, reason } = input;
      let out: { resolution: ResolutionRow; process: ProcessResult };
      try {
        out = await sequelize.transaction(async (t) => {
          await repo.lockEmployees([employeeId], t);
          await periods.assertUnlocked([workDate], t);
          if (!(await repo.recordExists(employeeId, workDate, t))) {
            throw notFound('Attendance record');
          }
          const before = await repo.resolutionOn(employeeId, workDate, t);
          if (before && !input.replace) {
            throw new AppError(
              409,
              'RESOLUTION_EXISTS',
              'The day already has a resolution; send replace: true to replace it',
              { resolutionId: before.id },
            );
          }
          if (before) await repo.deleteResolution(before.id, t);
          const after = await repo.insertResolution(
            { employeeId, workDate, kind, reason, actorId },
            t,
          );
          await repo.insertAdjustment(
            {
              employeeId,
              workDate,
              field: 'resolution',
              oldValue: before ? resolutionValue(before) : null,
              newValue: resolutionValue(after),
              reason,
              source: 'MANUAL',
              refId: after.id,
              actorId,
            },
            t,
          );
          await record(
            'attendance.resolved',
            { type: 'attendance_resolution', id: after.id },
            actorId,
            meta,
            reason,
            { ...(before && { before }), after },
            t,
          );
          return { resolution: after, process: await recompute(employeeId, workDate, t) };
        });
      } catch (err) {
        const e = err as { parent?: { code?: string; constraint?: string } };
        if (e.parent?.code === '23505' && e.parent.constraint === 'attendance_day_resolutions_uq') {
          throw new AppError(409, 'RESOLUTION_EXISTS', 'The day already has a resolution');
        }
        throw err;
      }
      return { ...out, record: await repo.findRecord(employeeId, workDate) };
    },

    /** Deletes a resolution (with a reason) and recomputes its day. */
    async remove(
      id: string,
      reason: string,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{ record: AttendanceRecordDto | null; process: ProcessResult }> {
      const found = await repo.resolutionById(id);
      if (!found) throw notFound('Resolution');
      const { employeeId, workDate } = found;
      const process = await sequelize.transaction(async (t) => {
        await repo.lockEmployees([employeeId], t);
        await periods.assertUnlocked([workDate], t);
        const before = await repo.resolutionById(id, t);
        if (!before || !(await repo.deleteResolution(id, t))) throw notFound('Resolution');
        await repo.insertAdjustment(
          {
            employeeId,
            workDate,
            field: 'resolution',
            oldValue: resolutionValue(before),
            newValue: null,
            reason,
            source: 'MANUAL',
            refId: id,
            actorId,
          },
          t,
        );
        await record(
          'attendance.resolution_deleted',
          { type: 'attendance_resolution', id },
          actorId,
          meta,
          reason,
          { before },
          t,
        );
        return recompute(employeeId, workDate, t);
      });
      return { record: await repo.findRecord(employeeId, workDate), process };
    },

    /**
     * Voids a log (it stays stored, Decision 4). `409 LOG_ALREADY_VOIDED` when it already is; an
     * unmatched log cannot be voided (`409 INVALID_STATE`).
     */
    async voidLog(
      input: CreateLogVoidInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{
      void: LogVoidDto;
      workDate: string;
      record: AttendanceRecordDto | null;
      process: ProcessResult;
    }> {
      const log = await matchedLog(input.logId);
      const { employeeId } = log;
      const out = await sequelize.transaction(async (t) => {
        await repo.lockEmployees([employeeId], t);
        const workDate = await lockLogDay(log, t);
        const created = await repo.insertVoid(log.id, input.reason, actorId, t);
        if (!created) {
          throw new AppError(409, 'LOG_ALREADY_VOIDED', 'The log is already voided');
        }
        await repo.insertAdjustment(
          {
            employeeId,
            workDate,
            field: 'log_void',
            oldValue: { logId: log.id, voided: false },
            newValue: { logId: log.id, voided: true, reason: input.reason },
            reason: input.reason,
            source: 'MANUAL',
            refId: log.id,
            actorId,
          },
          t,
        );
        await record(
          'attendance.log_voided',
          { type: 'attendance_log', id: log.id },
          actorId,
          meta,
          input.reason,
          { after: { ...created, employeeId, workDate, at: log.at } },
          t,
        );
        return { void: created, workDate, process: await recompute(employeeId, workDate, t) };
      });
      return { ...out, record: await repo.findRecord(employeeId, out.workDate) };
    },

    /**
     * Removes a manual void (with a reason): the log is live again. A void an import wrote when it
     * superseded the log can only be undone by an import (`409 INVALID_STATE`).
     */
    async unvoidLog(
      logId: string,
      reason: string,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{ workDate: string; record: AttendanceRecordDto | null; process: ProcessResult }> {
      const log = await matchedLog(logId);
      if (!log.voided) throw notFound('Void');
      if (isSupersedeVoid(log.voidReason)) {
        throw new AppError(
          409,
          'INVALID_STATE',
          'The log was superseded by an import; only an import can restore it',
        );
      }
      const { employeeId } = log;
      const out = await sequelize.transaction(async (t) => {
        await repo.lockEmployees([employeeId], t);
        const workDate = await lockLogDay(log, t);
        const removed = await repo.deleteVoid(log.id, t);
        if (!removed) throw notFound('Void');
        if (isSupersedeVoid(removed.reason)) {
          throw new AppError(
            409,
            'INVALID_STATE',
            'The log was superseded by an import; only an import can restore it',
          );
        }
        await repo.insertAdjustment(
          {
            employeeId,
            workDate,
            field: 'log_void',
            oldValue: { logId: log.id, voided: true, reason: removed.reason },
            newValue: { logId: log.id, voided: false },
            reason,
            source: 'MANUAL',
            refId: log.id,
            actorId,
          },
          t,
        );
        await record(
          'attendance.log_unvoided',
          { type: 'attendance_log', id: log.id },
          actorId,
          meta,
          reason,
          { before: { ...removed, employeeId, workDate, at: log.at } },
          t,
        );
        return { workDate, process: await recompute(employeeId, workDate, t) };
      });
      return { ...out, record: await repo.findRecord(employeeId, out.workDate) };
    },
  };
}
export type ResolutionsService = ReturnType<typeof createResolutionsService>;
export const resolutionsService = createResolutionsService();
