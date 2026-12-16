import { createHash } from 'node:crypto';
import type { ScheduleTargetType } from '@careview/shared';
import { ATTENDANCE_PROCESS_CHUNK } from '@careview/validation';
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
}

/** The job's single-flight key: sha256 of the sorted ids and the range. */
export function processJobKey(employeeIds: readonly string[], from: string, to: string): string {
  const ids = [...employeeIds].map((id) => id.toLowerCase()).sort();
  return createHash('sha256')
    .update(`${ids.join(',')}|${from}|${to}`)
    .digest('hex');
}

/**
 * Sends one job per chunk of 50 employees (sorted by id). On the stately queue a job with the
 * same key that is already queued absorbs this request (it has not run yet, so it will see the
 * new data); one that is running does not, and a second job is queued behind it (F3).
 */
export async function enqueueProcessJobs(
  employeeIds: readonly string[],
  from: string,
  to: string,
  reason: string,
  createdBy: string | null,
): Promise<string[]> {
  const ids = [...new Set(employeeIds.map((id) => id.toLowerCase()))].sort();
  const jobIds: string[] = [];
  for (let i = 0; i < ids.length; i += ATTENDANCE_PROCESS_CHUNK) {
    const chunk = ids.slice(i, i + ATTENDANCE_PROCESS_CHUNK);
    const data: AttendanceProcessJob = { employeeIds: chunk, from, to, reason };
    jobIds.push(
      await enqueue(QUEUES.attendanceProcess, data, {
        singletonKey: processJobKey(chunk, from, to),
        createdBy,
      }),
    );
  }
  return jobIds;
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
 * enqueues processing jobs for them, 50 employees per job, each covering the first to the last
 * such record date of its chunk. Who gets a record on each date (F24, Decision 11) is decided by
 * the job itself, so an employee whose status ends loses those records there.
 */
async function enqueueNow(w: RecomputeWindow): Promise<string[]> {
  let to = w.to;
  if (to === null) {
    const latest = await attendanceRepository.latestRecordDate();
    const today = todayInManila();
    to = latest !== null && latest > today ? latest : today;
  }
  if (to < w.from) return [];
  const { sql, replacements } = scopeOf(w);
  const spans = await attendanceRepository.recordSpans(sql, replacements, w.from, to);
  const jobIds: string[] = [];
  for (let i = 0; i < spans.length; i += ATTENDANCE_PROCESS_CHUNK) {
    const chunk = spans.slice(i, i + ATTENDANCE_PROCESS_CHUNK);
    const first = chunk.reduce((m, s) => (s.first < m ? s.first : m), chunk[0]!.first);
    const last = chunk.reduce((m, s) => (s.last > m ? s.last : m), chunk[0]!.last);
    jobIds.push(
      ...(await enqueueProcessJobs(
        chunk.map((s) => s.employeeId),
        first,
        last,
        w.reason,
        null,
      )),
    );
  }
  return jobIds;
}

export const attendanceRecompute = {
  /**
   * Enqueues recomputation of the window's existing unlocked records. With `t` it runs after `t`
   * commits (a rolled-back change enqueues nothing); a failure then is logged, since the change
   * itself is already committed. Without `t` it runs now and errors propagate.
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
    root.afterCommit(async () => {
      try {
        await enqueueNow(window);
      } catch (err) {
        logger.error({ err, reason: window.reason }, 'attendance recompute could not be enqueued');
      }
    });
  },
};
