import { DISCREPANCY_KINDS, UNMATCHED_LOG_KIND, type DiscrepancyCounts } from '@careview/shared';
import type { ListDiscrepanciesQuery } from '@careview/validation';
import type { Transaction } from 'sequelize';
import { AppError } from '../../utils/app-error.ts';
import { periodsRepository } from '../payroll-periods/periods.repository.ts';
import {
  attendanceRepository,
  type AttendanceRepository,
  type DiscrepancyDto,
} from './attendance.repository.ts';

/**
 * The discrepancy queue (Task 10): records on unlocked dates (an OPEN period or none) whose
 * status is PENDING_REVIEW or that carry OT_UNAPPROVED, NO_SCHEDULE, STRAY_LOG or AMBIGUOUS_ATTRIBUTION, unless the
 * day's resolution clears that kind (DISCREPANCY_CLEARED_BY). Unmatched logs (no employee) in the
 * range are a count only.
 */
export function createDiscrepanciesService(
  deps: { repo?: AttendanceRepository; periods?: Pick<typeof periodsRepository, 'get'> } = {},
) {
  const repo = deps.repo ?? attendanceRepository;
  const periods = deps.periods ?? periodsRepository;

  /**
   * Counts per kind over `[from, to]` (optionally one branch), plus `UNMATCHED_LOG`: live logs
   * without an employee whose Manila date is in the range (never filtered by branch: they have
   * no employee).
   */
  async function counts(
    q: { from: string; to: string; branchId?: string },
    t?: Transaction,
  ): Promise<DiscrepancyCounts> {
    const byKind = await repo.discrepancyCounts(q, t);
    return { ...byKind, [UNMATCHED_LOG_KIND]: await repo.unmatchedLogCount(q.from, q.to, t) };
  }

  return {
    counts,

    /** True when any record kind is open (unmatched logs are judged by the caller). */
    hasOpenRecords: (c: DiscrepancyCounts) => DISCREPANCY_KINDS.some((k) => c[k] > 0),

    async list(q: ListDiscrepanciesQuery): Promise<{
      data: DiscrepancyDto[];
      meta: { page: number; pageSize: number; total: number };
      range: { from: string; to: string };
      counts: DiscrepancyCounts;
    }> {
      let range: { from: string; to: string };
      if (q.periodId) {
        const period = await periods.get(q.periodId);
        if (!period) throw new AppError(404, 'NOT_FOUND', 'Payroll period not found');
        range = { from: period.startDate, to: period.endDate };
      } else {
        range = { from: q.from!, to: q.to! };
      }
      const branch = q.branchId ? { branchId: q.branchId } : {};
      const { rows, total } = await repo.discrepancies({
        ...range,
        ...branch,
        ...(q.kind && { kind: q.kind }),
        page: q.page,
        pageSize: q.pageSize,
      });
      return {
        data: rows,
        meta: { page: q.page, pageSize: q.pageSize, total },
        range,
        counts: await counts({ ...range, ...branch }),
      };
    },
  };
}
export type DiscrepanciesService = ReturnType<typeof createDiscrepanciesService>;
export const discrepanciesService = createDiscrepanciesService();
