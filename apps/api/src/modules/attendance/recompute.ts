import { createHash } from 'node:crypto';
import type { ScheduleTargetType } from '@careview/shared';
import { addDays } from '@careview/payroll-engine';
import { ATTENDANCE_PROCESS_CHUNK, MAX_ATTENDANCE_RANGE_DAYS } from '@careview/validation';
import type { Transaction } from 'sequelize';
import { enqueue } from '../../jobs/progress.ts';
import { QUEUES } from '../../jobs/queues.ts';
import { todayInManila } from '../../utils/dates.ts';
import { logger } from '../../utils/logger.ts';
import { attendanceRepository } from './attendance.repository.ts';

/**
 * The dates and people whose existing, unlocked daily attendance records must be recomputed
 * after a schedule, assignment, override, holiday, policy or employment change (Decision 10).
 * Locked records are never touched.
 */
export interface RecomputeWindow {
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  /**
   * `YYYY-MM-DD`, inclusive; `null` is open-ended and is capped at the later of today (Manila)
   * and the latest existing attendance record date.
   */
  to: string | null;
  /*
   * Scope: exactly one of `employeeIds`, `target`, `scheduleId` or `allEmployees` is set.
   */
  /** Limits the window to these employees. */
  employeeIds?: string[];
  /**
   * Everyone a department or branch assignment reaches: an employee counts on a date when their
   * Phase 3 employment history puts them in that department or branch on that date.
   */
  target?: { type: ScheduleTargetType; id: string };
  /**
   * Every employee whose shift in the window resolves (or resolved, per the record's shift
   * snapshot) to this schedule (a schedule edit).
   */
  scheduleId?: string;
  /**
   * Every employee with a record in the window: a national holiday or an attendance policy
   * version (neither is scoped to a person, department or branch). A LOCAL holiday uses
   * `target: { type: 'BRANCH', id }` instead.
   */
  allEmployees?: true;
  /** Why (the audited action name, for the job log). */
  reason: string;
}

/** Payload of one `attendance-process` job. */
export interface AttendanceProcessJob {
  /** At most ATTENDANCE_PROCESS_CHUNK (50). */
  employeeIds: string[];
  from: string;
  to: string;
  reason: string;
  /** Dates on which only existing records are recomputed (`ProcessRangeInput`). */
  existingOnlyDates?: string[];
}

/** The job's single-flight key: sha256 of the sorted ids, the range and the existing-only dates. */
export function processJobKey(
  employeeIds: readonly string[],
  from: string,
  to: string,
  existingOnlyDates: readonly string[] = [],
): string {
  const ids = [...employeeIds].map((id) => id.toLowerCase()).sort();
  const only = existingOnlyDates.length > 0 ? `|${[...existingOnlyDates].sort().join(',')}` : '';
  return createHash('sha256')
    .update(`${ids.join(',')}|${from}|${to}${only}`)
    .digest('hex');
}

/**
 * Sends one job per chunk of 50 employees (sorted by id). On the stately queue a job with the
 * same key that is already queued absorbs this request (it has not run yet, so it will see the
 * new data); one that is running does not, and a second job is queued behind it (F3). With
 * `transaction` the jobs are sent in it: they exist only if it commits. A range longer than
 * MAX_ATTENDANCE_RANGE_DAYS is split, so a job never exceeds 50 employees x 62 days.
 */
export async function enqueueProcessJobs(
  employeeIds: readonly string[],
  from: string,
  to: string,
  reason: string,
  createdBy: string | null,
  transaction?: Transaction,
  opts: { existingOnlyDates?: readonly string[] } = {},
): Promise<string[]> {
  const ids = [...new Set(employeeIds.map((id) => id.toLowerCase()))].sort();
  const jobIds: string[] = [];
  for (let start = from; start <= to; start = addDays(start, MAX_ATTENDANCE_RANGE_DAYS)) {
    const candidate = addDays(start, MAX_ATTENDANCE_RANGE_DAYS - 1);
    const end = candidate < to ? candidate : to;
    const only = (opts.existingOnlyDates ?? []).filter((d) => d >= start && d <= end);
    for (let i = 0; i < ids.length; i += ATTENDANCE_PROCESS_CHUNK) {
      const chunk = ids.slice(i, i + ATTENDANCE_PROCESS_CHUNK);
      const data: AttendanceProcessJob = {
        employeeIds: chunk,
        from: start,
        to: end,
        reason,
        ...(only.length > 0 && { existingOnlyDates: only }),
      };
      jobIds.push(
        await enqueue(QUEUES.attendanceProcess, data, {
          singletonKey: processJobKey(chunk, start, end, only),
          createdBy,
          ...(transaction && { transaction }),
        }),
      );
    }
  }
  return jobIds;
}

/**
 * Processing of `[from, to]` plus the day before and after, where only existing records are
 * recomputed (I2: a log in the range can belong to a neighbouring day's shift).
 */
export function enqueueProcessJobsAround(
  employeeIds: readonly string[],
  from: string,
  to: string,
  reason: string,
  createdBy: string | null,
  transaction?: Transaction,
): Promise<string[]> {
  const before = addDays(from, -1);
  const after = addDays(to, 1);
  return enqueueProcessJobs(employeeIds, before, after, reason, createdBy, transaction, {
    existingOnlyDates: [before, after],
  });
}

/** The SQL condition (on records `r`) and replacements that select a window's scope. */
function scopeOf(w: RecomputeWindow): { sql: string; replacements: Record<string, unknown> } {
  const onDate = (alias: string) =>
    `${alias}.valid_from <= r.work_date AND (${alias}.valid_to IS NULL OR ${alias}.valid_to >= r.work_date)`;
  if (w.employeeIds) {
    if (w.employeeIds.length === 0) return { sql: 'false', replacements: {} };
    return { sql: 'r.employee_id IN (:ids)', replacements: { ids: w.employeeIds } };
  }
  if (w.target) {
    if (w.target.type === 'EMPLOYEE') {
      return { sql: 'r.employee_id = :targetId', replacements: { targetId: w.target.id } };
    }
    const col = w.target.type === 'DEPARTMENT' ? 'department_id' : 'branch_id';
    return {
      sql: `EXISTS (SELECT 1 FROM employment_history eh WHERE eh.employee_id = r.employee_id
        AND eh.${col} = :targetId AND ${onDate('eh')})`,
      replacements: { targetId: w.target.id },
    };
  }
  if (w.scheduleId) {
    // Resolved to it before (snapshot) or now (an assignment of it reaches the employee that day).
    return {
      sql: `r.shift_snapshot->>'scheduleId' = CAST(:scheduleId AS text)
        OR EXISTS (SELECT 1 FROM schedule_assignments a
          WHERE a.schedule_id = :scheduleId AND ${onDate('a')}
            AND ((a.target_type = 'EMPLOYEE' AND a.target_id = r.employee_id)
              OR EXISTS (SELECT 1 FROM employment_history eh
                WHERE eh.employee_id = r.employee_id AND ${onDate('eh')}
                  AND ((a.target_type = 'DEPARTMENT' AND a.target_id = eh.department_id)
                    OR (a.target_type = 'BRANCH' AND a.target_id = eh.branch_id)))))`,
      replacements: { scheduleId: w.scheduleId },
    };
  }
  if (w.allEmployees) return { sql: 'true', replacements: {} };
  throw new Error('RecomputeWindow needs employeeIds, target, scheduleId or allEmployees');
}

/**
 * Finds the employees with existing, unapproved records on unlocked dates in the window and
 * enqueues processing jobs for them: 50 employees per chunk, and each chunk's span (first to last
 * such record date) split into windows of at most MAX_ATTENDANCE_RANGE_DAYS (62) days, each job
 * naming only the chunk's employees with records overlapping its window. So every job stays
 * within 50 employees x 62 days. Who gets a record on each date (F24, Decision 11) is decided by
 * the job itself, so an employee whose status ends loses those records there. The window is
 * widened by a day each side first (I2): attribution competes across adjacent days, so a change
 * on D can move a log to or from D-1 or D+1. Only existing records are touched, and unchanged
 * ones are hash no-ops.
 */
async function enqueueNow(w: RecomputeWindow): Promise<string[]> {
  let to = w.to;
  if (to === null) {
    const latest = await attendanceRepository.latestRecordDate();
    const today = todayInManila();
    to = latest !== null && latest > today ? latest : today;
  }
  if (to < w.from) return [];
  const from = addDays(w.from, -1);
  to = addDays(to, 1);
  const { sql, replacements } = scopeOf(w);
  const spans = await attendanceRepository.recordSpans(sql, replacements, from, to);
  const jobIds: string[] = [];
  for (let i = 0; i < spans.length; i += ATTENDANCE_PROCESS_CHUNK) {
    const chunk = spans.slice(i, i + ATTENDANCE_PROCESS_CHUNK);
    const first = chunk.reduce((m, s) => (s.first < m ? s.first : m), chunk[0]!.first);
    const last = chunk.reduce((m, s) => (s.last > m ? s.last : m), chunk[0]!.last);
    for (let start = first; start <= last; start = addDays(start, MAX_ATTENDANCE_RANGE_DAYS)) {
      const candidate = addDays(start, MAX_ATTENDANCE_RANGE_DAYS - 1);
      const end = candidate < last ? candidate : last;
      const ids = chunk.filter((s) => s.first <= end && s.last >= start).map((s) => s.employeeId);
      if (ids.length > 0)
        jobIds.push(...(await enqueueProcessJobs(ids, start, end, w.reason, null)));
    }
  }
  return jobIds;
}

/**
 * Merges the windows one transaction collected: every `employeeIds` window becomes one (union of
 * ids, earliest from, latest or open-ended to), every `allEmployees` window one; other scopes
 * are kept, exact duplicates dropped. Widening a window is harmless: only existing records are
 * recomputed, and unchanged ones are hash no-ops.
 */
export function coalesceWindows(windows: readonly RecomputeWindow[]): RecomputeWindow[] {
  const merge = (
    list: RecomputeWindow[],
  ): Omit<RecomputeWindow, 'employeeIds' | 'allEmployees'> => ({
    from: list.reduce((m, w) => (w.from < m ? w.from : m), list[0]!.from),
    to: list.some((w) => w.to === null)
      ? null
      : list.reduce((m, w) => (w.to! > m ? w.to! : m), list[0]!.to!),
    reason: [...new Set(list.map((w) => w.reason))].join(','),
  });
  const out: RecomputeWindow[] = [];
  const people = windows.filter((w) => w.employeeIds);
  if (people.length > 0) {
    out.push({
      ...merge(people),
      employeeIds: [...new Set(people.flatMap((w) => w.employeeIds!))].sort(),
    });
  }
  const everyone = windows.filter((w) => w.allEmployees);
  if (everyone.length > 0) out.push({ ...merge(everyone), allEmployees: true });
  const seen = new Set<string>();
  for (const w of windows) {
    if (w.employeeIds || w.allEmployees) continue;
    const key = JSON.stringify(w);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

/** The windows a still-open transaction has collected (one afterCommit hook per transaction). */
const pending = new WeakMap<Transaction, RecomputeWindow[]>();

/** The whole window in the log, so a lost enqueue can be replayed by hand. */
async function enqueueOrLog(w: RecomputeWindow): Promise<void> {
  try {
    await enqueueNow(w);
  } catch (err) {
    logger.error(
      {
        err,
        window: {
          from: w.from,
          to: w.to,
          reason: w.reason,
          employeeIds: w.employeeIds,
          target: w.target,
          scheduleId: w.scheduleId,
          allEmployees: w.allEmployees,
        },
      },
      'attendance recompute could not be enqueued; replay this window',
    );
  }
}

export const attendanceRecompute = {
  /**
   * Enqueues recomputation of the window's existing unlocked records. With `t` the window is
   * collected on the outermost transaction and every window it collected is coalesced and
   * enqueued once it commits (one hook per transaction, so an import touching many employees
   * makes one pass, not one per row); a rolled-back change enqueues nothing, and a failure after
   * the commit is logged with the full window. Without `t` it runs now and errors propagate.
   */
  async enqueueForWindow(window: RecomputeWindow, t?: Transaction): Promise<void> {
    if (!t) {
      await enqueueNow(window);
      return;
    }
    // A savepoint "commits" while its outer transaction is still open: wait for the outermost
    // one. (A rolled-back savepoint inside a committed transaction still enqueues: harmless, a
    // recompute only recomputes from the stored data.)
    let root = t as Transaction & { parent?: Transaction };
    while (root.parent) root = root.parent as Transaction & { parent?: Transaction };
    const list = pending.get(root);
    if (list) {
      list.push(window);
      return;
    }
    const windows = [window];
    pending.set(root, windows);
    root.afterCommit(async () => {
      pending.delete(root);
      for (const w of coalesceWindows(windows)) await enqueueOrLog(w);
    });
  },
};
