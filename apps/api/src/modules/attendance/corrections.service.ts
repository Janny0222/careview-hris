import type { Readable } from 'node:stream';
import type { AuditAction } from '@careview/shared';
import type {
  ApproveCorrectionInput,
  CreateCorrectionInput,
  ListCorrectionsQuery,
  OwnCorrectionsQuery,
  RejectCorrectionInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { storage as defaultStorage, type StorageDriver } from '../../integrations/storage/index.ts';
import { AppError } from '../../utils/app-error.ts';
import { todayInManila } from '../../utils/dates.ts';
import { sniffFile } from '../../utils/file-sniff.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { cleanFileName } from '../documents/documents.service.ts';
import { employeesRepository } from '../employees/employees.repository.ts';
import { createFilesService, filesService, type FilesService } from '../files/index.ts';
import { periodsService } from '../payroll-periods/index.ts';
import { addDays, resolveShift } from '../schedules/resolve-shift.ts';
import type { AttendanceRecordDto, ProcessResult } from './attendance.models.ts';
import { attendanceRepository, type AttendanceRepository } from './attendance.repository.ts';
import { toInstant } from './attendance.service.ts';
import {
  correctionsRepository,
  type CorrectionDto,
  type CorrectionRow,
  type CorrectionState,
  type CorrectionsRepository,
} from './corrections.repository.ts';
import { aroundDay, processService, type ProcessService } from './process.service.ts';

const MIME = { pdf: 'application/pdf', png: 'image/png', jpeg: 'image/jpeg' } as const;

const notFound = (what = 'Correction request') =>
  new AppError(404, 'NOT_FOUND', `${what} not found`);

/** I5: a work date after the employee's separation (or before the hire). */
const employeeSeparated = () =>
  new AppError(
    409,
    'EMPLOYEE_SEPARATED',
    'The employee is not active on this date (separated, archived or not yet hired)',
  );
const invalid = (field: string, message: string) =>
  new AppError(400, 'VALIDATION_FAILED', message, { field });
const notAvailable = () =>
  new AppError(409, 'FILE_NOT_AVAILABLE', 'This file is not available for download.');
const isMissingBlob = (err: unknown) => (err as { code?: string } | null)?.code === 'ENOENT';

const dbError = (err: unknown) =>
  (err as { parent?: { code?: string; constraint?: string } }).parent ?? {};

/** The API shape: the proof is described by `proof`; the internal file id stays server-side. */
export function toCorrectionDto({ fileId, ...dto }: CorrectionRow): CorrectionDto {
  void fileId;
  return dto;
}

/** What the upload route hands over: the buffered `proof` part. */
export interface UploadedProof {
  buffer: Buffer;
  originalName: string;
}

export interface ProofDownload {
  stream: Readable;
  mime: string;
  originalName: string;
}

/**
 * Attendance correction requests (Task 11). The employee files one for an own work date (one
 * PENDING per day); a reviewer holding `attendance:correction:approve` approves it (CORRECTION
 * logs, adjustment rows, audit and the day's recompute, in one transaction under the period lock
 * protocol) or rejects it with a note. The `/me` methods take the session's user and always
 * query with `employee_id` = that user's employee, so another employee's request is 404.
 */
export function createCorrectionsService(
  deps: {
    repo?: CorrectionsRepository;
    attendance?: AttendanceRepository;
    process?: Pick<ProcessService, 'processRange'>;
    audit?: AuditService;
    periods?: Pick<typeof periodsService, 'assertUnlocked'>;
    files?: FilesService;
    storage?: StorageDriver;
    employeeIdOfUser?: (userId: string) => Promise<string | null>;
  } = {},
) {
  const repo = deps.repo ?? correctionsRepository;
  const attendance = deps.attendance ?? attendanceRepository;
  const processor = deps.process ?? processService;
  const audit = deps.audit ?? auditService;
  const periods = deps.periods ?? periodsService;
  const storage = deps.storage ?? defaultStorage;
  const files = deps.files ?? (deps.storage ? createFilesService(storage) : filesService);
  const employeeIdOfUser =
    deps.employeeIdOfUser ?? ((id) => employeesRepository.employeeIdOfUser(id));

  function record(
    action: AuditAction,
    id: string,
    actorId: string,
    meta: RequestMeta,
    change: { before?: unknown; after: unknown; reason?: string },
    t: Transaction,
  ) {
    return audit.record(
      {
        action,
        resourceType: 'attendance_correction',
        resourceId: id,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        ...(change.before !== undefined && { before: change.before }),
        after: change.after,
        ...(change.reason !== undefined && { reason: change.reason }),
      },
      { transaction: t },
    );
  }

  /** The employee behind a session, or 404 when the account is not linked to one. */
  async function ownEmployeeId(userId: string): Promise<string> {
    const id = await employeeIdOfUser(userId);
    if (!id) throw new AppError(404, 'NOT_FOUND', 'No employee record is linked to your account');
    return id;
  }

  /** The re-read after a committed write (the row cannot vanish: requests are never deleted). */
  async function reload(id: string): Promise<CorrectionDto> {
    return toCorrectionDto((await repo.find(id))!);
  }

  /** A reviewer can never decide a request of the employee linked to their own user. */
  async function assertNotOwn(req: CorrectionRow, actorId: string): Promise<void> {
    if (req.requestedBy === actorId || (await employeeIdOfUser(actorId)) === req.employeeId) {
      throw new AppError(
        409,
        'SAME_AUTHOR',
        'A correction request must be decided by someone other than the employee who filed it',
      );
    }
  }

  function assertPending(state: CorrectionState, version?: number): void {
    if (state.status !== 'PENDING') {
      throw new AppError(409, 'INVALID_STATE', `The request is already ${state.status}`);
    }
    if (version !== undefined && state.version !== version) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'The request was changed by someone else; reload and try again',
      );
    }
  }

  /** The logs as instants; each on the work date or the day after (overnight OUT). */
  function parseLogs(workDate: string, logs: { at: string; type: 'IN' | 'OUT' }[]) {
    const nextDay = addDays(workDate, 1);
    return logs.map((l) => {
      const parsed = { ...toInstant(l.at), type: l.type };
      const date = parsed.local.slice(0, 10);
      if (date !== workDate && date !== nextDay) {
        throw invalid('logs', 'Each log must be on the work date or the day after');
      }
      return parsed;
    });
  }

  /** Opens a proof (409 unless the scan marked it CLEAN) and audits the download. */
  async function openProof(
    req: CorrectionRow,
    actorId: string,
    via: 'self' | 'review',
    meta: RequestMeta,
  ): Promise<ProofDownload> {
    if (!req.fileId) throw notFound('Proof');
    let opened;
    try {
      opened = await files.openForDownload(req.fileId);
    } catch (err) {
      if (isMissingBlob(err)) throw notAvailable();
      throw err;
    }
    if (opened.row.scanStatus !== 'CLEAN') {
      opened.stream.destroy();
      throw notAvailable();
    }
    try {
      await sequelize.transaction((t) =>
        record(
          'attendance.correction_proof_downloaded',
          req.id,
          actorId,
          meta,
          { after: { employeeId: req.employeeId, fileId: req.fileId, via } },
          t,
        ),
      );
    } catch (err) {
      opened.stream.destroy();
      throw err;
    }
    return { stream: opened.stream, mime: opened.row.mime, originalName: opened.row.originalName };
  }

  return {
    // ---- the employee (/me) -----------------------------------------------------------------

    /**
     * Files a request for the session's employee: the date is today or earlier, has an own
     * record or is a scheduled workday, and is not locked; one PENDING request per day
     * (`409 CORRECTION_EXISTS`). The optional proof (pdf/png/jpeg, content matching the
     * extension) is stored under `attendance-proofs/` and quarantined until the scan job marks it
     * CLEAN. The blob is removed if anything up to the commit fails.
     */
    async create(
      userId: string,
      input: CreateCorrectionInput,
      proof: UploadedProof | undefined,
      meta: RequestMeta,
    ): Promise<CorrectionDto> {
      const employeeId = await ownEmployeeId(userId);
      const { workDate } = input;
      if (workDate > todayInManila()) invalidDate('A correction cannot be filed for a future date');
      const logs = parseLogs(workDate, input.logs);
      if (new Set(logs.map((l) => `${l.local}|${l.type}`)).size !== logs.length) {
        throw invalid('logs', 'The same time and type is listed more than once');
      }
      if (logs.some((l) => Date.parse(l.instant) > Date.now())) {
        throw invalid('logs', 'A log time cannot be in the future');
      }
      let proofType: keyof typeof MIME | undefined;
      let originalName: string | undefined;
      if (proof) {
        originalName = cleanFileName(proof.originalName);
        const type = sniffFile(proof.buffer, originalName);
        if (type !== 'pdf' && type !== 'png' && type !== 'jpeg') {
          throw new AppError(
            422,
            'FILE_REJECTED',
            'Only PDF, PNG and JPEG files whose content matches their extension are accepted.',
          );
        }
        proofType = type;
      }

      const current = await attendance.findRecord(employeeId, workDate);
      if (!current) {
        const shift = await resolveShift(employeeId, workDate);
        if (!shift || shift.day.isRestDay) {
          invalidDate('The date has no attendance record and is not a scheduled workday');
        }
      }
      await periods.assertUnlocked([workDate, ...logs.map((l) => l.local.slice(0, 10))]);
      if (await repo.hasPending(employeeId, workDate)) throw pendingExists();

      const usedLogs = current ? await attendance.logsByIds(current.computedFrom.logIds) : [];
      const currentSnapshot = {
        record: current && {
          status: current.status,
          flags: current.flags,
          firstIn: current.firstIn,
          lastOut: current.lastOut,
          workedMin: current.workedMin,
          lateMin: current.lateMin,
          undertimeMin: current.undertimeMin,
          computedAt: current.computedAt,
        },
        logs: usedLogs.map((l) => ({ id: l.id, at: l.at, type: l.type, source: l.source })),
      };
      const requested = {
        logs: logs.map((l) => ({ at: l.local, type: l.type })),
        note: input.note ?? null,
      };

      let storageKey: string | undefined;
      let id: string;
      try {
        id = await sequelize.transaction(async (t) => {
          let fileId: string | null = null;
          if (proof && proofType && originalName) {
            const stored = await files.store(
              {
                buffer: proof.buffer,
                originalName,
                mime: MIME[proofType],
                prefix: 'attendance-proofs',
                requiresScan: true,
                uploadedBy: userId,
              },
              t,
            );
            storageKey = stored.storageKey;
            fileId = stored.id;
          }
          const newId = await repo.insert(
            {
              employeeId,
              workDate,
              currentSnapshot,
              requested,
              reason: input.reason,
              fileId,
              requestedBy: userId,
            },
            t,
          );
          await record(
            'attendance.correction_requested',
            newId,
            userId,
            meta,
            {
              after: { employeeId, workDate, requested, fileId, status: 'PENDING' },
              reason: input.reason,
            },
            t,
          );
          return newId;
        });
      } catch (err) {
        if (storageKey) await storage.delete(storageKey).catch(() => undefined);
        const db = dbError(err);
        if (db.code === '23505' && db.constraint === 'attendance_correction_requests_pending_uq') {
          throw pendingExists();
        }
        throw err;
      }
      return reload(id);
    },

    async listOwn(userId: string, q: OwnCorrectionsQuery) {
      const employeeId = await ownEmployeeId(userId);
      const { rows, total } = await repo.list({ ...q, employeeId });
      return {
        data: rows.map(toCorrectionDto),
        meta: { page: q.page, pageSize: q.pageSize, total },
      };
    },

    /** Cancels an own PENDING request (`409 INVALID_STATE` once decided). */
    async cancel(userId: string, id: string, meta: RequestMeta): Promise<CorrectionDto> {
      const employeeId = await ownEmployeeId(userId);
      await sequelize.transaction(async (t) => {
        const state = await repo.lock(id, employeeId, t);
        if (!state) throw notFound();
        assertPending(state);
        await repo.setStatus(id, { status: 'CANCELLED' }, t);
        await record(
          'attendance.correction_cancelled',
          id,
          userId,
          meta,
          {
            before: { status: state.status, version: state.version },
            after: { status: 'CANCELLED', version: state.version + 1 },
          },
          t,
        );
      });
      return reload(id);
    },

    async ownProof(userId: string, id: string, meta: RequestMeta): Promise<ProofDownload> {
      const req = await repo.find(id, await ownEmployeeId(userId));
      if (!req) throw notFound();
      return openProof(req, userId, 'self', meta);
    },

    // ---- the reviewer -------------------------------------------------------------------------

    async list(q: ListCorrectionsQuery) {
      const { rows, total } = await repo.list(q);
      return {
        data: rows.map(toCorrectionDto),
        meta: { page: q.page, pageSize: q.pageSize, total },
      };
    },

    /** The request with the day's live record (null when it has none). */
    async detail(
      id: string,
    ): Promise<{ request: CorrectionDto; record: AttendanceRecordDto | null }> {
      const req = await repo.find(id);
      if (!req) throw notFound();
      return {
        request: toCorrectionDto(req),
        record: await attendance.findRecord(req.employeeId, req.workDate),
      };
    },

    async proof(id: string, actorId: string, meta: RequestMeta): Promise<ProofDownload> {
      const req = await repo.find(id);
      if (!req) throw notFound();
      return openProof(req, actorId, 'review', meta);
    },

    /**
     * Approves a PENDING request. One transaction, period lock protocol: the employee's advisory
     * lock, the request row FOR UPDATE (status and version re-checked), then the locking form of
     * the period check on the work date and every log date (`409 PERIOD_LOCKED`), then one
     * CORRECTION log per requested time (pointing at the request; nothing is voided), one
     * adjustment row each, the status change and its audit row, and the recompute of the day
     * (and D+1 when a log falls on it) through `processRange`. A requested time that already
     * exists as a live log of the employee (any source) is skipped, with a `log_already_stored`
     * adjustment row and a `skipped` entry in the audit row, so restating the whole day works.
     * A time matching a voided log of the employee (any source or device), or held by an
     * unlinked log under the idempotency key, is `409 LOG_EXISTS` (F27): the void is never undone.
     */
    async approve(
      id: string,
      input: ApproveCorrectionInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{
      request: CorrectionDto;
      record: AttendanceRecordDto | null;
      process: ProcessResult;
    }> {
      const req = await repo.find(id);
      if (!req) throw notFound();
      await assertNotOwn(req, actorId);
      const { employeeId, workDate, reason } = req;
      const logs = parseLogs(workDate, req.requested.logs);
      const nextDay = addDays(workDate, 1);
      const to = logs.some((l) => l.local.slice(0, 10) === nextDay) ? nextDay : workDate;
      const note = input.note ?? null;
      let process: ProcessResult;
      try {
        process = await sequelize.transaction(async (t) => {
          await attendance.lockEmployees([employeeId], t);
          const state = await repo.lock(id, undefined, t);
          if (!state) throw notFound();
          assertPending(state, input.version);
          const employee = await attendance.employeeForDay(employeeId, workDate, t);
          if (!employee) throw notFound('Employee');
          // I5: an archived or separated employee's days up to the separation, never after.
          if (!employee.active) throw employeeSeparated();
          const { employeeNo } = employee;
          await periods.assertUnlocked([workDate, ...logs.map((l) => l.local.slice(0, 10))], t);
          const inserted: { logId: string; at: string; type: 'IN' | 'OUT' }[] = [];
          const skipped: { logId: string; at: string; type: 'IN' | 'OUT'; source: string }[] = [];
          for (const l of logs) {
            const stored = await repo.storedAt(
              { employeeId, employeeNo, loggedAt: l.instant, logType: l.type },
              t,
            );
            const live = stored.find((s) => s.own && !s.voided);
            if (live) {
              // The time already exists as a live log: restating it changes nothing.
              const already = { logId: live.id, at: l.local, type: l.type, source: live.source };
              skipped.push(already);
              await attendance.insertAdjustment(
                {
                  employeeId,
                  workDate,
                  field: 'log_already_stored',
                  oldValue: null,
                  newValue: already,
                  reason,
                  source: 'CORRECTION_REQUEST',
                  refId: id,
                  actorId,
                },
                t,
              );
              continue;
            }
            if (stored.some((s) => (s.own && s.voided) || s.holdsKey)) {
              // A voided log of the employee (any source or device: re-adding the time would undo
              // the void, which is never done), or a log holding the idempotency key.
              throw new AppError(
                409,
                'LOG_EXISTS',
                `The requested ${l.type} at ${l.local} is already stored as a voided or unlinked log and cannot be added again; reject the request or ask for a different time`,
                { at: l.local, type: l.type },
              );
            }
            const row = await repo.insertCorrectionLog(
              {
                employeeId,
                employeeNo,
                loggedAt: l.instant,
                logType: l.type,
                enteredBy: actorId,
                reason,
                requestId: id,
              },
              t,
            );
            inserted.push({ logId: row.id, at: row.at, type: l.type });
            await attendance.insertAdjustment(
              {
                employeeId,
                workDate,
                field: 'log',
                oldValue: null,
                newValue: { logId: row.id, at: row.at, type: l.type, source: 'CORRECTION' },
                reason,
                source: 'CORRECTION_REQUEST',
                refId: id,
                actorId,
              },
              t,
            );
          }
          await repo.setStatus(id, { status: 'APPROVED', reviewedBy: actorId, note }, t);
          await record(
            'attendance.correction_approved',
            id,
            actorId,
            meta,
            {
              before: { status: state.status, version: state.version },
              after: {
                status: 'APPROVED',
                version: state.version + 1,
                employeeId,
                workDate,
                logs: inserted,
                skipped,
                note,
              },
            },
            t,
          );
          return processor.processRange(aroundDay(employeeId, workDate, to), t);
        });
      } catch (err) {
        const db = dbError(err);
        if (db.code === '23505' && db.constraint === 'raw_attendance_logs_idem_uq') {
          throw new AppError(409, 'LOG_EXISTS', 'A log with that time and type is already stored');
        }
        throw err;
      }
      return {
        request: await reload(id),
        record: await attendance.findRecord(employeeId, workDate),
        process,
      };
    },

    /** Rejects a PENDING request; the note tells the employee why. */
    async reject(
      id: string,
      input: RejectCorrectionInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<{ request: CorrectionDto }> {
      const req = await repo.find(id);
      if (!req) throw notFound();
      await assertNotOwn(req, actorId);
      await sequelize.transaction(async (t) => {
        const state = await repo.lock(id, undefined, t);
        if (!state) throw notFound();
        assertPending(state, input.version);
        await repo.setStatus(id, { status: 'REJECTED', reviewedBy: actorId, note: input.note }, t);
        await record(
          'attendance.correction_rejected',
          id,
          actorId,
          meta,
          {
            before: { status: state.status, version: state.version },
            after: { status: 'REJECTED', version: state.version + 1, note: input.note },
          },
          t,
        );
      });
      return { request: await reload(id) };
    },
  };
}

function invalidDate(message: string): never {
  throw invalid('workDate', message);
}

function pendingExists(): AppError {
  return new AppError(
    409,
    'CORRECTION_EXISTS',
    'A pending correction request for that date already exists; cancel it to file a new one',
  );
}

export type CorrectionsService = ReturnType<typeof createCorrectionsService>;
export const correctionsService = createCorrectionsService();
