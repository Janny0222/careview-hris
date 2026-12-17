import { addDays } from '@careview/payroll-engine';
import type { Transaction } from 'sequelize';
import { attendanceRepository } from '../attendance/attendance.repository.ts';
import type { AuditService } from '../audit/index.ts';
import {
  SUPERSEDED_VOID_PREFIX,
  supersededReason,
  type DtrBatchRow,
  type DtrImportsRepository,
  type DtrIssue,
  type DtrLogInsert,
  type DtrRowPayload,
  type DtrStoredRow,
} from './imports.repository.ts';

/** Logs per INSERT statement (Decision 15). */
export const LOG_INSERT_CHUNK = 500;

/** The issue a row gets when its date was locked after validation. */
export const periodLockedAtCommit = (format: DtrBatchRow['format']): DtrIssue => ({
  code: 'PERIOD_LOCKED',
  field: format === 'A' ? 'timestamp' : 'date',
  severity: 'ERROR',
  message: 'The date is in a payroll period whose attendance was approved after validation',
});

export interface CommitChunkContext {
  batch: DtrBatchRow;
  /** The confirming user: voids and adjustments are theirs. */
  actorId: string;
  correlationId: string;
  repo: DtrImportsRepository;
  audit: AuditService;
  lockedDates: (from: string, to: string, t: Transaction) => Promise<Set<string>>;
  chunkSize: number;
}

const payloadOf = (r: DtrStoredRow) => r.payload as DtrRowPayload;
const isAlreadyImported = (r: DtrStoredRow) =>
  (r.issues as DtrIssue[]).some((i) => i.code === 'ALREADY_IMPORTED');

/** The date validation checked a row's lock on: the log's Manila date (A), the work date (B). */
function rowDate(format: DtrBatchRow['format'], r: DtrStoredRow): string | null {
  const p = payloadOf(r);
  return format === 'B' ? p.workDate : (p.logs[0]?.at.slice(0, 10) ?? null);
}

/**
 * Commits the next chunk of a batch's committable rows in transaction `t` and returns how many
 * rows it took (0 when none are left). Per row, as Task 8 documented above
 * `createDtrImportsService`:
 * - a row whose date is now locked (an approved period) becomes INVALID PERIOD_LOCKED, nothing
 *   of it is written;
 * - its logs are inserted (`batch_id`, the normalized employee number in `employee_no_raw`, NULL
 *   employee for an unknown one, Format B `raw.workDate`) with ON CONFLICT DO NOTHING, so a key
 *   already stored, by an earlier batch or an earlier attempt, is never inserted twice;
 * - usable rows only (matched, not ALREADY_IMPORTED): `restores` lose their supersede void (an
 *   adjustment row and a `dtr.log_restored` audit entry each), `supersedes` are voided with
 *   `supersededReason(batchId)` (an adjustment row each), and Format B declares the break of
 *   the work date (blank removes it).
 * Every committed row gets `committed_at`, so a retry resumes after the last committed chunk.
 * Daily records are not touched here: processing is enqueued after the commit (F15).
 */
export async function commitDtrChunk(ctx: CommitChunkContext, t: Transaction): Promise<number> {
  const { batch, repo, actorId } = ctx;
  const rows = await repo.pendingCommitRows(batch.id, ctx.chunkSize, t);
  if (rows.length === 0) return 0;

  const locked = await ctx.lockedDates(batch.rangeStart, addDays(batch.rangeEnd, 1), t);
  const lockedRows = rows.filter((r) => {
    const d = rowDate(batch.format, r);
    return d !== null && locked.has(d);
  });
  const lockedNos = new Set(lockedRows.map((r) => r.rowNo));
  const open = rows.filter((r) => !lockedNos.has(r.rowNo));

  const logs: DtrLogInsert[] = open.flatMap((r) => {
    const p = payloadOf(r);
    return p.logs.map((l) => ({
      employeeId: r.employeeId,
      employeeNo: r.employeeNo!,
      at: l.at,
      type: l.type,
      deviceId: l.deviceId,
      sourceRow: r.rowNo,
      raw: batch.format === 'B' ? { workDate: p.workDate, breakMinutes: p.breakMinutes } : null,
    }));
  });
  for (let i = 0; i < logs.length; i += LOG_INSERT_CHUNK) {
    await repo.insertLogs(batch.id, logs.slice(i, i + LOG_INSERT_CHUNK), t);
  }

  const usable = open.filter((r) => r.employeeId !== null && !isAlreadyImported(r));
  const reason = supersededReason(batch.id);
  for (const r of usable) {
    const p = payloadOf(r);
    const workDate = rowDate(batch.format, r)!;
    const adjust = (logId: string, oldValue: object, newValue: object, why: string) =>
      attendanceRepository.insertAdjustment(
        {
          employeeId: r.employeeId!,
          workDate,
          field: 'log_void',
          oldValue: { logId, ...oldValue },
          newValue: { logId, ...newValue },
          reason: why,
          source: 'MANUAL',
          refId: batch.id,
          actorId,
        },
        t,
      );
    for (const removed of await repo.deleteVoids(p.restores ?? [], SUPERSEDED_VOID_PREFIX, t)) {
      const why = `Restored by DTR import batch ${batch.id}`;
      await adjust(removed.logId, { voided: true, reason: removed.reason }, { voided: false }, why);
      await ctx.audit.record(
        {
          action: 'dtr.log_restored',
          resourceType: 'attendance_import_batch',
          resourceId: batch.id,
          actorUserId: actorId,
          correlationId: ctx.correlationId,
          reason: why,
          after: {
            logId: removed.logId,
            employeeId: r.employeeId,
            workDate,
            voidReason: removed.reason,
            batchId: batch.id,
          },
        },
        { transaction: t },
      );
    }
    for (const logId of await repo.insertVoids(p.supersedes ?? [], reason, actorId, t)) {
      await adjust(logId, { voided: false }, { voided: true, reason }, reason);
    }
  }
  if (batch.format === 'B') {
    await repo.writeBreaks(
      batch.id,
      usable.map((r) => ({
        employeeId: r.employeeId!,
        workDate: payloadOf(r).workDate!,
        minutes: payloadOf(r).breakMinutes,
      })),
      t,
    );
  }

  await repo.markRowsCommitted(
    batch.id,
    open.map((r) => r.rowNo),
    t,
  );
  await repo.markRowsCommitted(
    batch.id,
    lockedRows.map((r) => r.rowNo),
    t,
    periodLockedAtCommit(batch.format),
  );
  return rows.length;
}
