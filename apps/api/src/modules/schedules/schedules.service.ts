import type { AuditAction, ScheduleTargetType } from '@careview/shared';
import {
  scheduleDaysIssues,
  type ArchiveScheduleInput,
  type CreateScheduleAssignmentInput,
  type CreateScheduleInput,
  type CreateScheduleOverrideInput,
  type ListScheduleAssignmentsQuery,
  type ListScheduleOverridesQuery,
  type ListSchedulesQuery,
  type ResolvedScheduleQuery,
  type UpdateScheduleAssignmentInput,
  type UpdateScheduleInput,
} from '@careview/validation';
import type { ShiftInstance } from '@careview/payroll-engine';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { attendanceRecompute } from '../attendance/recompute.ts';
import { employeesRepository } from '../employees/employees.repository.ts';
import { periodsService, type PeriodsService } from '../payroll-periods/index.ts';
import { addDays, daysBetween, resolveShifts, shiftKey } from './resolve-shift.ts';
import type {
  ScheduleAssignmentDto,
  ScheduleDto,
  ScheduleOverrideDto,
} from './schedules.models.ts';
import { schedulesRepository, type SchedulesRepository } from './schedules.repository.ts';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const staleVersion = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'The record was changed by someone else; reload and try again',
  );
const invalid = (message: string) => new AppError(400, 'VALIDATION_FAILED', message);

/** Stands for "no end date" when asking which dates of an open-ended range are locked. */
const FAR_FUTURE = '9999-12-31';

/** Maps the database errors a write can cause onto API errors. */
function mapDbError(err: unknown): unknown {
  const e = err as { parent?: { code?: string }; original?: { code?: string } };
  const code = e.parent?.code ?? e.original?.code;
  if (code === '23P01') {
    return new AppError(
      409,
      'SCHEDULE_OVERLAP',
      'The dates overlap another schedule assignment for the same employee, department or branch',
    );
  }
  if (code === '23505') {
    return new AppError(409, 'CONFLICT', 'A record with those values already exists');
  }
  if (code === '23503') return new AppError(404, 'NOT_FOUND', 'A referenced record was not found');
  if (code === '23514') return invalid('The schedule fields are not valid');
  return err;
}

/** The date ranges that differ between two (possibly open-ended) assignment ranges. */
function changedSegments(
  old: { from: string; to: string | null },
  next: { from: string; to: string | null },
): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  if (old.from !== next.from) {
    const lo = old.from < next.from ? old.from : next.from;
    const hi = old.from < next.from ? next.from : old.from;
    out.push({ from: lo, to: addDays(hi, -1) });
  }
  if (old.to !== next.to) {
    const a = old.to ?? FAR_FUTURE;
    const b = next.to ?? FAR_FUTURE;
    const lo = a < b ? a : b;
    const hi = a < b ? b : a;
    out.push({ from: addDays(lo, 1), to: hi });
  }
  return out;
}

export interface ResolvedDay {
  date: string;
  shift: ShiftInstance | null;
}

export function createSchedulesService(
  repo: SchedulesRepository = schedulesRepository,
  periods: PeriodsService = periodsService,
  audit: AuditService = auditService,
) {
  function record(
    action: AuditAction,
    resourceType: string,
    resourceId: string,
    actorId: string,
    meta: RequestMeta,
    t: Transaction,
    change: { before?: unknown; after?: unknown; reason?: string },
  ) {
    return audit.record(
      {
        action,
        resourceType,
        resourceId,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        ...(change.before !== undefined && { before: change.before }),
        ...(change.after !== undefined && { after: change.after }),
        ...(change.reason && { reason: change.reason }),
      },
      { transaction: t },
    );
  }

  /** Throws `409 PERIOD_LOCKED` when any date of `[from, to]` lies in an approved period. */
  async function assertRangeUnlocked(from: string, to: string | null, t: Transaction) {
    const locked = await periods.lockedDates(from, to ?? FAR_FUTURE, t);
    if (locked.size > 0) {
      throw new AppError(
        409,
        'PERIOD_LOCKED',
        'The dates include a payroll period whose attendance is approved',
        { dates: [...locked].sort() },
      );
    }
  }

  async function requireSchedule(id: string, t?: Transaction, lock = false): Promise<ScheduleDto> {
    const schedule = await repo.getSchedule(id, t, lock);
    if (!schedule) throw notFound('Schedule');
    return schedule;
  }

  /**
   * The schedule an assignment points at must exist and fit the anchor. It must be active only when
   * the assignment is new or moves to it: an assignment on a since-archived schedule can still be
   * end-dated.
   */
  async function checkAssignmentSchedule(
    scheduleId: string,
    anchor: string | null,
    t: Transaction,
    requireActive: boolean,
  ): Promise<void> {
    const schedule = await repo.getSchedule(scheduleId, t);
    if (!schedule) throw notFound('Schedule');
    if (requireActive && !schedule.active) {
      throw new AppError(409, 'INVALID_STATE', 'The schedule is archived and cannot be assigned');
    }
    if (schedule.shiftType === 'ROTATING' && !anchor) {
      throw invalid('A rotating schedule needs rotationAnchorDate');
    }
    if (schedule.shiftType !== 'ROTATING' && anchor) {
      throw invalid('rotationAnchorDate is only for rotating schedules');
    }
  }

  function targetWindow(
    targetType: ScheduleTargetType,
    targetId: string,
  ): { employeeIds: string[] } | { target: { type: ScheduleTargetType; id: string } } {
    return targetType === 'EMPLOYEE'
      ? { employeeIds: [targetId] }
      : { target: { type: targetType, id: targetId } };
  }

  async function calendar(employeeId: string, q: ResolvedScheduleQuery): Promise<ResolvedDay[]> {
    const shifts = await resolveShifts([employeeId], q.from, q.to);
    const out: ResolvedDay[] = [];
    for (let n = 0; n <= daysBetween(q.from, q.to); n += 1) {
      const d = addDays(q.from, n);
      out.push({ date: d, shift: shifts.get(shiftKey(employeeId, d)) ?? null });
    }
    return out;
  }

  return {
    // ---- schedules -----------------------------------------------------------------------
    listSchedules(query: ListSchedulesQuery): Promise<ScheduleDto[]> {
      return repo.listSchedules(query.active === undefined ? undefined : query.active === 'true');
    },

    getSchedule: (id: string) => requireSchedule(id),

    async createSchedule(
      input: CreateScheduleInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<ScheduleDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const id = await repo.insertSchedule(
            {
              code: input.code,
              name: input.name,
              shiftType: input.shiftType,
              rotationLengthDays: input.rotationLengthDays ?? null,
              otEligible: input.otEligible,
              ndEligible: input.ndEligible,
            },
            actorId,
            t,
          );
          await repo.replaceDays(id, input.days, t);
          const after = await requireSchedule(id, t);
          await record('schedule.created', 'work_schedule', id, actorId, meta, t, { after });
          return after;
        });
      } catch (err) {
        if ((err as { parent?: { code?: string } }).parent?.code === '23505') {
          throw new AppError(409, 'CONFLICT', 'That schedule code is already in use');
        }
        throw mapDbError(err);
      }
    },

    /** Edits are audited and recompute the unlocked records of everyone assigned (Decision 10). */
    async updateSchedule(
      id: string,
      input: UpdateScheduleInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<ScheduleDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await requireSchedule(id, t, true);
          if (input.days) {
            const issues = scheduleDaysIssues(
              before.shiftType,
              before.rotationLengthDays,
              input.days,
            );
            if (issues.length > 0) throw invalid(issues.join('; '));
          }
          const { version, days, ...changes } = input;
          const ok = await repo.updateSchedule(id, version, changes, actorId, t);
          if (!ok) throw staleVersion();
          if (days) await repo.replaceDays(id, days, t);
          const after = await requireSchedule(id, t);
          await record('schedule.updated', 'work_schedule', id, actorId, meta, t, {
            before,
            after,
          });
          const span = await repo.assignmentSpan(id, t);
          if (span) {
            await attendanceRecompute.enqueueForWindow(
              { ...span, scheduleId: id, reason: 'schedule.updated' },
              t,
            );
          }
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /** Deactivates the schedule: it can no longer be assigned; existing assignments still resolve. */
    async archiveSchedule(
      id: string,
      input: ArchiveScheduleInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<ScheduleDto> {
      return sequelize.transaction(async (t) => {
        const before = await requireSchedule(id, t, true);
        const ok = await repo.updateSchedule(id, input.version, { active: false }, actorId, t);
        if (!ok) throw staleVersion();
        const after = await requireSchedule(id, t);
        await record('schedule.archived', 'work_schedule', id, actorId, meta, t, {
          before,
          after,
          ...(input.reason && { reason: input.reason }),
        });
        return after;
      });
    },

    // ---- assignments ---------------------------------------------------------------------
    listAssignments: (q: ListScheduleAssignmentsQuery) => repo.listAssignments(q),

    async createAssignment(
      input: CreateScheduleAssignmentInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<ScheduleAssignmentDto> {
      const validTo = input.validTo ?? null;
      try {
        return await sequelize.transaction(async (t) => {
          const target = await repo.targetState(input.targetType, input.targetId, t);
          if (!target) throw notFound('Assignment target');
          if (target.archived) {
            throw new AppError(
              409,
              'INVALID_STATE',
              'The target is archived and cannot be assigned',
            );
          }
          await checkAssignmentSchedule(
            input.scheduleId,
            input.rotationAnchorDate ?? null,
            t,
            true,
          );
          if (input.targetType === 'EMPLOYEE')
            await assertRangeUnlocked(input.validFrom, validTo, t);
          const id = await repo.insertAssignment(
            {
              targetType: input.targetType,
              targetId: input.targetId,
              scheduleId: input.scheduleId,
              validFrom: input.validFrom,
              validTo,
              rotationAnchorDate: input.rotationAnchorDate ?? null,
            },
            actorId,
            t,
          );
          const after = (await repo.getAssignment(id, t))!;
          await record('schedule_assignment.created', 'schedule_assignment', id, actorId, meta, t, {
            after,
          });
          await attendanceRecompute.enqueueForWindow(
            {
              from: input.validFrom,
              to: validTo,
              ...targetWindow(input.targetType, input.targetId),
              reason: 'schedule_assignment.created',
            },
            t,
          );
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /**
     * Employee assignments may not change any locked date: moving a boundary checks only the dates
     * that gain or lose the schedule, changing the schedule or anchor checks the whole range.
     * Department and branch assignments are allowed; recompute skips locked records.
     */
    async updateAssignment(
      id: string,
      input: UpdateScheduleAssignmentInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<ScheduleAssignmentDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await repo.getAssignment(id, t, true);
          if (!before) throw notFound('Assignment');
          const next = {
            scheduleId: input.scheduleId ?? before.scheduleId,
            validFrom: input.validFrom ?? before.validFrom,
            validTo: input.validTo === undefined ? before.validTo : input.validTo,
            rotationAnchorDate:
              input.rotationAnchorDate === undefined
                ? before.rotationAnchorDate
                : input.rotationAnchorDate,
          };
          if (next.validTo !== null && next.validTo < next.validFrom) {
            throw invalid('validTo must not be before validFrom');
          }
          await checkAssignmentSchedule(
            next.scheduleId,
            next.rotationAnchorDate,
            t,
            next.scheduleId !== before.scheduleId,
          );

          const oldRange = { from: before.validFrom, to: before.validTo };
          const newRange = { from: next.validFrom, to: next.validTo };
          if (before.targetType === 'EMPLOYEE') {
            const sameContent =
              next.scheduleId === before.scheduleId &&
              next.rotationAnchorDate === before.rotationAnchorDate;
            const segments = sameContent
              ? changedSegments(oldRange, newRange)
              : [
                  {
                    from: oldRange.from < newRange.from ? oldRange.from : newRange.from,
                    to:
                      oldRange.to === null || newRange.to === null
                        ? FAR_FUTURE
                        : oldRange.to > newRange.to
                          ? oldRange.to
                          : newRange.to,
                  },
                ];
            for (const s of segments) await assertRangeUnlocked(s.from, s.to, t);
          }

          const ok = await repo.updateAssignment(id, input.version, next, actorId, t);
          if (!ok) throw staleVersion();
          const after = (await repo.getAssignment(id, t))!;
          await record('schedule_assignment.updated', 'schedule_assignment', id, actorId, meta, t, {
            before,
            after,
          });
          await attendanceRecompute.enqueueForWindow(
            {
              from: oldRange.from < newRange.from ? oldRange.from : newRange.from,
              to:
                oldRange.to === null || newRange.to === null
                  ? null
                  : oldRange.to > newRange.to
                    ? oldRange.to
                    : newRange.to,
              ...targetWindow(before.targetType, before.targetId),
              reason: 'schedule_assignment.updated',
            },
            t,
          );
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /**
     * Deletes an assignment that never covered a locked date. One that did is kept: end-date it
     * instead (PATCH `validTo`), which the lock rule then checks.
     */
    async deleteAssignment(id: string, actorId: string, meta: RequestMeta): Promise<void> {
      await sequelize.transaction(async (t) => {
        const before = await repo.getAssignment(id, t, true);
        if (!before) throw notFound('Assignment');
        const locked = await periods.lockedDates(before.validFrom, before.validTo ?? FAR_FUTURE, t);
        if (locked.size > 0) {
          throw new AppError(
            409,
            'PERIOD_LOCKED',
            'The assignment covers a locked date and cannot be deleted; end-date it instead',
            { dates: [...locked].sort() },
          );
        }
        await repo.deleteAssignment(id, t);
        await record('schedule_assignment.deleted', 'schedule_assignment', id, actorId, meta, t, {
          before,
        });
        await attendanceRecompute.enqueueForWindow(
          {
            from: before.validFrom,
            to: before.validTo,
            ...targetWindow(before.targetType, before.targetId),
            reason: 'schedule_assignment.deleted',
          },
          t,
        );
      });
    },

    // ---- overrides -----------------------------------------------------------------------
    listOverrides: (q: ListScheduleOverridesQuery) => repo.listOverrides(q),

    async createOverride(
      input: CreateScheduleOverrideInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<ScheduleOverrideDto> {
      try {
        return await sequelize.transaction(async (t) => {
          if (!(await repo.targetState('EMPLOYEE', input.employeeId, t))) {
            throw notFound('Employee');
          }
          await periods.assertUnlocked([input.workDate], t);
          const { employeeId, workDate, reason, ...day } = input;
          const id = await repo.insertOverride({ employeeId, workDate, reason, day }, actorId, t);
          const after = (await repo.getOverride(id, t))!;
          await record('schedule_override.created', 'schedule_override', id, actorId, meta, t, {
            after,
            reason,
          });
          await attendanceRecompute.enqueueForWindow(
            {
              from: workDate,
              to: workDate,
              employeeIds: [employeeId],
              reason: 'schedule_override.created',
            },
            t,
          );
          return after;
        });
      } catch (err) {
        if ((err as { parent?: { code?: string } }).parent?.code === '23505') {
          throw new AppError(
            409,
            'CONFLICT',
            'An override already exists for that employee and date',
          );
        }
        throw mapDbError(err);
      }
    },

    async deleteOverride(id: string, actorId: string, meta: RequestMeta): Promise<void> {
      await sequelize.transaction(async (t) => {
        const before = await repo.getOverride(id, t, true);
        if (!before) throw notFound('Override');
        await periods.assertUnlocked([before.workDate], t);
        await repo.deleteOverride(id, t);
        await record('schedule_override.deleted', 'schedule_override', id, actorId, meta, t, {
          before,
        });
        await attendanceRecompute.enqueueForWindow(
          {
            from: before.workDate,
            to: before.workDate,
            employeeIds: [before.employeeId],
            reason: 'schedule_override.deleted',
          },
          t,
        );
      });
    },

    // ---- resolved calendar ---------------------------------------------------------------
    /** The resolved calendar of an employee (404 when the employee does not exist). */
    async employeeCalendar(employeeId: string, q: ResolvedScheduleQuery): Promise<ResolvedDay[]> {
      if (!(await employeesRepository.exists(employeeId))) throw notFound('Employee');
      return calendar(employeeId, q);
    },

    /** The signed-in user's own calendar; the employee comes from the account, never a param. */
    async ownCalendar(userId: string, q: ResolvedScheduleQuery): Promise<ResolvedDay[]> {
      const employeeId = await employeesRepository.employeeIdOfUser(userId);
      if (!employeeId) throw notFound('Employee record');
      return calendar(employeeId, q);
    },
  };
}
export type SchedulesService = ReturnType<typeof createSchedulesService>;
export const schedulesService = createSchedulesService();
