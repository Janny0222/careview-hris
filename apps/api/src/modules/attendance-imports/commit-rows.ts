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
  /** The confirming user: voids, links and adjustments are theirs. */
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

/** Idempotency-key order (Decision 15): concurrent commits touch the unique index in one order. */
function byKey(a: DtrLogInsert, b: DtrLogInsert): number {
  const ka = [a.employeeNo, a.at, a.type ?? '', a.deviceId ?? ''];
  const kb = [b.employeeNo, b.at, b.type ?? '', b.deviceId ?? ''];
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i]! < kb[i]!) return -1;
    if (ka[i]! > kb[i]!) return 1;
  }
  return 0;
}

/**
 * Commits the next chunk of a batch's committable rows in transaction `t` and returns how many
 * rows it took (0 when none are left). It first takes the advisory lock of every matched employee
 * in the chunk (sorted ids, as `processRange` takes them). Then, per row, as Task 8 documented
 * above `createDtrImportsService`:
 * - a row whose date is now locked (an approved period) becomes INVALID PERIOD_LOCKED, nothing
 *   of it is written;
 * - its logs are inserted in idempotency-key order (`batch_id`, the normalized employee number in
 *   `employee_no_raw`, NULL employee for an unknown one, Format B `raw.workDate`) with ON CONFLICT
 *   DO NOTHING, so a key already stored, by an earlier batch or an earlier attempt, is never
 *   inserted twice;
 * - a matched row's keys stored earlier without an employee (imported while the number was
 *   unknown) are linked to it with the permitted UPDATE (`employee_id` from NULL), a `log_link`
 *   adjustment each and one `dtr.relinked` audit entry per employee; its Format B break follows;
 * - usable rows (matched, not ALREADY_IMPORTED): `restores` lose their supersede void (an
 *   adjustment row and a `dtr.log_restored` audit entry each); the `supersedes` still live at
 *   commit are voided with `supersededReason(batchId)` (an adjustment row and a
 *   `dtr.log_superseded` audit entry each); Format B declares the break of the work date (blank
 *   removes it).
 * Every committed row gets `committed_at`, so a retry resumes after the last committed chunk.
 * Daily records are not touched here: processing is enqueued after the commit (F15).
 */
export async function commitDtrChunk(ctx: CommitChunkContext, t: Transaction): Promise<number> {
  const { batch, repo, actorId } = ctx;
  const rows = await repo.pendingCommitRows(batch.id, ctx.chunkSize, t);
  if (rows.length === 0) return 0;
  const employeeIds = [...new Set(rows.flatMap((r) => (r.employeeId ? [r.employeeId] : [])))];
  await attendanceRepository.lockEmployees(employeeIds.sort(), t);

  const locked = await ctx.lockedDates(batch.rangeStart, addDays(batch.rangeEnd, 1), t);
  const lockedRows = rows.filter((r) => {
    const d = rowDate(batch.format, r);
    return d !== null && locked.has(d);
  });
  const lockedNos = new Set(lockedRows.map((r) => r.rowNo));
  const open = rows.filter((r) => !lockedNos.has(r.rowNo));
  const rowByNo = new Map(open.map((r) => [r.rowNo, r]));

  const logs: DtrLogInsert[] = open
    .flatMap((r) => {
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
    })
    .sort(byKey);
  for (let i = 0; i < logs.length; i += LOG_INSERT_CHUNK) {
    await repo.insertLogs(batch.id, logs.slice(i, i + LOG_INSERT_CHUNK), t);
  }

  const adjust = (
    r: DtrStoredRow,
    field: 'log_void' | 'log_link',
    logId: string,
    change: { old: object; new: object; reason: string },
  ) =>
    attendanceRepository.insertAdjustment(
      {
        employeeId: r.employeeId!,
        workDate: rowDate(batch.format, r)!,
        field,
        oldValue: { logId, ...change.old },
        newValue: { logId, ...change.new },
        reason: change.reason,
        source: 'MANUAL',
        refId: batch.id,
        actorId,
      },
      t,
    );
  const audit = (
    action: 'dtr.log_restored' | 'dtr.log_superseded' | 'dtr.relinked',
    resource: { type: 'attendance_import_batch' | 'employee'; id: string },
    reason: string,
    after: Record<string, unknown>,
  ) =>
    ctx.audit.record(
      {
        action,
        resourceType: resource.type,
        resourceId: resource.id,
        actorUserId: actorId,
        correlationId: ctx.correlationId,
        reason,
        after: { ...after, batchId: batch.id },
      },
      { transaction: t },
    );

  // Keys stored while the number was unknown now belong to the matched employee.
  const linkReason = `Linked to the employee by DTR import batch ${batch.id}`;
  const linked = await repo.linkLogsByKey(
    logs.filter((l) => l.employeeId !== null),
    t,
  );
  const linkedRows = new Map<number, DtrStoredRow>();
  for (const l of linked) {
    const r = rowByNo.get(l.sourceRow)!;
    linkedRows.set(r.rowNo, r);
    await adjust(r, 'log_link', l.id, {
      old: { employeeId: null },
      new: { employeeId: r.employeeId },
      reason: linkReason,
    });
  }

  const usable = open.filter((r) => r.employeeId !== null && !isAlreadyImported(r));
  const supersedeReason = supersededReason(batch.id);
  const batchResource = { type: 'attendance_import_batch', id: batch.id } as const;
  for (const r of usable) {
    const p = payloadOf(r);
    const workDate = rowDate(batch.format, r)!;
    const restoreReason = `Restored by DTR import batch ${batch.id}`;
    for (const removed of await repo.deleteVoids(p.restores ?? [], SUPERSEDED_VOID_PREFIX, t)) {
      await adjust(r, 'log_void', removed.logId, {
        old: { voided: true, reason: removed.reason },
        new: { voided: false },
        reason: restoreReason,
      });
      await audit('dtr.log_restored', batchResource, restoreReason, {
        logId: removed.logId,
        employeeId: r.employeeId,
        workDate,
        voidReason: removed.reason,
      });
    }
    // Re-read at commit: a log voided since validation (by a person or another batch) stands.
    const live = await repo.liveLogIds(p.supersedes ?? [], t);
    for (const logId of await repo.insertVoids(live, supersedeReason, actorId, t)) {
      await adjust(r, 'log_void', logId, {
        old: { voided: false },
        new: { voided: true, reason: supersedeReason },
        reason: supersedeReason,
      });
      await audit('dtr.log_superseded', batchResource, supersedeReason, {
        logId,
        employeeId: r.employeeId,
        workDate,
      });
    }
  }

  const breakRows = new Map([...usable, ...linkedRows.values()].map((r) => [r.rowNo, r]));
  const breaks =
    batch.format === 'B'
      ? [...breakRows.values()].map((r) => ({
          rowNo: r.rowNo,
          employeeId: r.employeeId!,
          workDate: payloadOf(r).workDate!,
          minutes: payloadOf(r).breakMinutes,
        }))
      : [];
  await repo.writeBreaks(batch.id, breaks, t);

  const linkedByEmployee = new Map<string, string[]>();
  for (const l of linked) {
    linkedByEmployee.set(l.employeeId, [...(linkedByEmployee.get(l.employeeId) ?? []), l.id]);
  }
  for (const [employeeId, logIds] of linkedByEmployee) {
    const linkedNos = new Set(
      [...linkedRows.values()].filter((r) => r.employeeId === employeeId).map((r) => r.rowNo),
    );
    await audit('dtr.relinked', { type: 'employee', id: employeeId }, linkReason, {
      employeeNo: rowByNo.get([...linkedNos][0]!)!.employeeNo,
      logCount: logIds.length,
      logIds: logIds.sort(),
      breaksDeclared: breaks
        .filter((b) => linkedNos.has(b.rowNo))
        .map((b) => ({ workDate: b.workDate, minutes: b.minutes })),
    });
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
