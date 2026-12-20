import type { HolidayType } from '@careview/shared';
import {
  holidayShapeIssues,
  type CreateHolidayInput,
  type ListHolidaysQuery,
  type OwnHolidaysQuery,
  type UpdateHolidayInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { attendanceRecompute, type RecomputeWindow } from '../attendance/recompute.ts';
import { employeesRepository } from '../employees/employees.repository.ts';
import { loadEmployment } from '../schedules/index.ts';
import { dbCode, invalid, notFound, recordAudit, staleVersion } from './audit-record.ts';
import type { HolidayDto, HolidayRefDto } from './holidays.models.ts';
import { holidaysRepository, type HolidaysRepository } from './holidays.repository.ts';

function mapDbError(err: unknown): unknown {
  switch (dbCode(err)) {
    case '23505':
      return new AppError(
        409,
        'CONFLICT',
        'A holiday with that date, name and branch already exists',
      );
    case '23503':
      return new AppError(404, 'NOT_FOUND', 'The branch was not found');
    case '23514':
      return invalid('The holiday fields are not valid');
    default:
      return err;
  }
}

/** A national or company holiday affects everyone; a LOCAL one only the branch (Decision 10). */
function windowFor(
  h: { date: string; holidayType: HolidayType; branchId: string | null },
  reason: string,
): RecomputeWindow {
  return {
    from: h.date,
    to: h.date,
    reason,
    ...(h.holidayType === 'LOCAL' && h.branchId
      ? { target: { type: 'BRANCH' as const, id: h.branchId } }
      : { allEmployees: true as const }),
  };
}

export function createHolidaysService(
  repo: HolidaysRepository = holidaysRepository,
  audit: AuditService = auditService,
) {
  const record = (
    action: Parameters<typeof recordAudit>[1],
    id: string,
    actorId: string,
    meta: RequestMeta,
    t: Transaction,
    change: Parameters<typeof recordAudit>[7],
  ) => recordAudit(audit, action, 'holiday', id, actorId, meta, t, change);

  return {
    list(q: ListHolidaysQuery): Promise<HolidayDto[]> {
      const from = q.year !== undefined ? `${q.year}-01-01` : q.from;
      const to = q.year !== undefined ? `${q.year}-12-31` : q.to;
      return repo.list({
        from,
        to,
        branchId: q.branchId,
        holidayType: q.holidayType,
      });
    },

    /**
     * Holidays on `[from, to]` for the attendance processor. With `branchIds`, national rows plus
     * LOCAL rows of those branches; without, every row whatever its branch.
     */
    forRange(from: string, to: string, branchIds?: readonly string[]): Promise<HolidayRefDto[]> {
      return repo.forRange(from, to, branchIds);
    },

    async create(
      input: CreateHolidayInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<HolidayDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const after = await repo.insert(
            {
              date: input.date,
              name: input.name,
              holidayType: input.holidayType,
              branchId: input.branchId ?? null,
              sourceReference: input.sourceReference ?? null,
            },
            actorId,
            t,
          );
          await record('holiday.created', after.id, actorId, meta, t, { after });
          await attendanceRecompute.enqueueForWindow(windowFor(after, 'holiday.created'), t);
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /** The type is fixed; moving a holiday recomputes both the old and the new date. */
    async update(
      id: string,
      input: UpdateHolidayInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<HolidayDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await repo.get(id, t, true);
          if (!before) throw notFound('Holiday');
          const { version, ...changes } = input;
          const next = {
            date: changes.date ?? before.date,
            name: changes.name ?? before.name,
            branchId: changes.branchId === undefined ? before.branchId : changes.branchId,
            sourceReference:
              changes.sourceReference === undefined
                ? before.sourceReference
                : changes.sourceReference,
          };
          const issues = holidayShapeIssues({ holidayType: before.holidayType, ...next });
          if (issues.length > 0) throw invalid(issues.map((i) => i.message).join('; '));
          const after = await repo.update(id, version, changes, actorId, t);
          if (!after) throw staleVersion();
          await record('holiday.updated', id, actorId, meta, t, { before, after });
          await attendanceRecompute.enqueueForWindow(windowFor(before, 'holiday.updated'), t);
          if (before.date !== after.date || before.branchId !== after.branchId) {
            await attendanceRecompute.enqueueForWindow(windowFor(after, 'holiday.updated'), t);
          }
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    async delete(id: string, actorId: string, meta: RequestMeta): Promise<void> {
      await sequelize.transaction(async (t) => {
        const before = await repo.get(id, t, true);
        if (!before) throw notFound('Holiday');
        await repo.delete(id, t);
        await record('holiday.deleted', id, actorId, meta, t, { before });
        await attendanceRecompute.enqueueForWindow(windowFor(before, 'holiday.deleted'), t);
      });
    },

    /**
     * The signed-in employee's holidays for a year: national and company ones, plus LOCAL ones of
     * the branch the employee belonged to on that date (Phase 3 employment history). The employee
     * comes from the account, never a parameter.
     */
    async ownHolidays(userId: string, q: OwnHolidaysQuery): Promise<HolidayDto[]> {
      const employeeId = await employeesRepository.employeeIdOfUser(userId);
      if (!employeeId) throw notFound('Employee record');
      const from = `${q.year}-01-01`;
      const to = `${q.year}-12-31`;
      const [holidays, employment] = await Promise.all([
        repo.list({ from, to }),
        loadEmployment([employeeId], from, to),
      ]);
      return holidays.filter(
        (h) =>
          h.branchId === null ||
          employment.some(
            (e) =>
              e.branchId === h.branchId &&
              e.validFrom <= h.date &&
              (e.validTo === null || e.validTo >= h.date),
          ),
      );
    },
  };
}
export type HolidaysService = ReturnType<typeof createHolidaysService>;
export const holidaysService = createHolidaysService();
