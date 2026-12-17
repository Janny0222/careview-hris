import { MAX_PERIOD_DAYS } from '@careview/shared';
import type { CreatePeriodInput, ListPeriodsQuery, UpdatePeriodInput } from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { PeriodDto } from './periods.models.ts';
import {
  periodsRepository,
  type PeriodFields,
  type PeriodsRepository,
} from './periods.repository.ts';

const notFound = () => new AppError(404, 'NOT_FOUND', 'Payroll period not found');
const staleVersion = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'The record was changed by someone else; reload and try again',
  );

/** Maps the database errors a write can cause onto API errors. */
function mapDbError(err: unknown): unknown {
  const e = err as { parent?: { code?: string }; original?: { code?: string } };
  const code = e.parent?.code ?? e.original?.code;
  if (code === '23P01') {
    return new AppError(409, 'PERIOD_OVERLAP', 'The dates overlap another payroll period');
  }
  if (code === '23505') return new AppError(409, 'CONFLICT', 'That period code is already in use');
  if (code === '23514') {
    return new AppError(400, 'VALIDATION_FAILED', 'The period dates or fields are not valid');
  }
  return err;
}

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

function assertRange(startDate: string, endDate: string): void {
  if (endDate < startDate) {
    throw new AppError(400, 'VALIDATION_FAILED', 'The period must not end before it starts');
  }
  if (dayNumber(endDate) - dayNumber(startDate) + 1 > MAX_PERIOD_DAYS) {
    throw new AppError(
      400,
      'VALIDATION_FAILED',
      `A period cannot be longer than ${MAX_PERIOD_DAYS} days`,
    );
  }
}

export function createPeriodsService(
  repo: PeriodsRepository = periodsRepository,
  audit: AuditService = auditService,
) {
  function record(
    action: 'payroll_period.created' | 'payroll_period.updated',
    actorId: string,
    meta: RequestMeta,
    transaction: Transaction,
    change: { before?: PeriodDto; after: PeriodDto },
  ) {
    return audit.record(
      {
        action,
        resourceType: 'payroll_period',
        resourceId: change.after.id,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        ...(change.before && { before: change.before }),
        after: change.after,
      },
      { transaction },
    );
  }

  /**
   * The dates in `[from, to]` inside an APPROVED period, as `YYYY-MM-DD`. With `t` this is the
   * locking form: FOR SHARE on the overlapping periods until `t` ends (see the repository).
   */
  async function lockedDates(from: string, to: string, t?: Transaction): Promise<Set<string>> {
    if (to < from) return new Set();
    return new Set(await repo.lockedDates(from, to, t));
  }

  return {
    list(query: ListPeriodsQuery): Promise<PeriodDto[]> {
      return repo.list(query);
    },

    lockedDates,

    /**
     * Throws `409 PERIOD_LOCKED` when any of `dates` (`YYYY-MM-DD`) is in an approved period. Every
     * attendance writer calls it with its write transaction `t` (the locking form), after taking
     * its employee advisory locks, so a period approval cannot interleave with the write.
     */
    async assertUnlocked(dates: string[], t?: Transaction): Promise<void> {
      if (dates.length === 0) return;
      const sorted = [...dates].sort();
      const locked = await lockedDates(sorted[0]!, sorted[sorted.length - 1]!, t);
      const hit = [...new Set(dates)].filter((d) => locked.has(d)).sort();
      if (hit.length > 0) {
        throw new AppError(
          409,
          'PERIOD_LOCKED',
          'The date is in a payroll period whose attendance is approved',
          { dates: hit },
        );
      }
    },

    async create(input: CreatePeriodInput, actorId: string, meta: RequestMeta): Promise<PeriodDto> {
      assertRange(input.startDate, input.endDate);
      try {
        return await sequelize.transaction(async (transaction) => {
          const after = await repo.insert(
            { ...input, payDate: input.payDate ?? null },
            actorId,
            transaction,
          );
          await record('payroll_period.created', actorId, meta, transaction, { after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /** Only while OPEN: an APPROVED period is `409 PERIOD_LOCKED` until it is reopened. */
    async update(
      id: string,
      input: UpdatePeriodInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PeriodDto> {
      const { version, ...changes } = input;
      try {
        return await sequelize.transaction(async (transaction) => {
          const before = await repo.lock(id, transaction);
          if (!before) throw notFound();
          if (before.attendanceStatus === 'APPROVED') {
            throw new AppError(
              409,
              'PERIOD_LOCKED',
              'The period attendance is approved; reopen it before editing',
            );
          }
          assertRange(changes.startDate ?? before.startDate, changes.endDate ?? before.endDate);
          const fields: Partial<PeriodFields> = {};
          for (const [key, value] of Object.entries(changes)) {
            if (value !== undefined) (fields as Record<string, unknown>)[key] = value;
          }
          const after = await repo.update(id, version, fields, actorId, transaction);
          if (!after) throw staleVersion();
          await record('payroll_period.updated', actorId, meta, transaction, { before, after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },
  };
}
export type PeriodsService = ReturnType<typeof createPeriodsService>;
export const periodsService = createPeriodsService();
