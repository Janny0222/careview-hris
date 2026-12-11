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
  /** Limits the window to these employees. */
  employeeIds?: string[];
  /** Limits the window to everyone a department or branch assignment reaches. */
  target?: { type: ScheduleTargetType; id: string };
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
