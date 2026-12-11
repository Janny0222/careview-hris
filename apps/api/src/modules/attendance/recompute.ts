import type { ScheduleTargetType } from '@careview/shared';
import type { Transaction } from 'sequelize';

/**
 * The dates and people whose existing, unlocked daily attendance records must be recomputed
 * after a schedule, assignment, override, holiday or policy change (Decision 10). Locked
 * records are never touched.
 */
export interface RecomputeWindow {
  /** `YYYY-MM-DD`, inclusive. */
  from: string;
  /** `YYYY-MM-DD`, inclusive; `null` is open-ended. */
  to: string | null;
  /*
   * Scope: exactly one of `employeeIds`, `target`, `scheduleId` or `allEmployees` is set.
   */
  /** Limits the window to these employees. */
  employeeIds?: string[];
  /** Limits the window to everyone a department or branch assignment reaches. */
  target?: { type: ScheduleTargetType; id: string };
  /** Every employee whose shift in the window resolves to this schedule (a schedule edit). */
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

/**
 * Stub: Task 6 replaces `enqueueForWindow` with the pg-boss enqueue. Callers pass their
 * transaction so the job is only queued if the change commits.
 */
export const attendanceRecompute = {
  enqueueForWindow(window: RecomputeWindow, t?: Transaction): Promise<void> {
    // Intentionally empty until Task 6.
    void window;
    void t;
    return Promise.resolve();
  },
};
