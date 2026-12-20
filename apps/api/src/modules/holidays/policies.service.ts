import type { AttendancePolicy } from '@careview/payroll-engine';
import type {
  ActivatePolicyInput,
  CreatePolicyInput,
  UpdatePolicyInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { attendanceRecompute } from '../attendance/recompute.ts';
import { dbCode, invalid, notFound, recordAudit, staleVersion } from './audit-record.ts';
import type { PolicyDto, PolicyPeriod } from './holidays.models.ts';
import { policiesRepository, type PoliciesRepository } from './holidays.repository.ts';

function mapDbError(err: unknown): unknown {
  switch (dbCode(err)) {
    case '23P01':
      return new AppError(
        409,
        'POLICY_OVERLAP',
        'The dates overlap another active attendance policy version',
      );
    case '23505':
      return new AppError(409, 'CONFLICT', 'That policy version number already exists');
    case '23514':
      return invalid('The policy fields are not valid');
    default:
      return err;
  }
}

/** The engine's view of a stored version (the exact shape `processDay` takes). */
export function toEnginePolicy(p: PolicyDto): AttendancePolicy {
  return {
    version: p.version,
    graceMinutes: p.graceMinutes,
    lateMode: p.lateMode,
    lateRounding: p.lateRounding,
    undertimeRounding: p.undertimeRounding,
    duplicateScanSeconds: p.duplicateScanSeconds,
    minOtMinutes: p.minOtMinutes,
    attributionToleranceMinutes: p.attributionToleranceMinutes,
    otTailMinutes: p.otTailMinutes,
    ndStart: p.ndStart,
    ndEnd: p.ndEnd,
    normalDayMinutes: p.normalDayMinutes,
  };
}

/** The policy in force on `date` among the periods `forRange` returned, or undefined. */
export function policyOn(
  periods: readonly PolicyPeriod[],
  date: string,
): AttendancePolicy | undefined {
  return periods.find((p) => p.validFrom <= date && (p.validTo === null || p.validTo >= date))
    ?.policy;
}

export function createPoliciesService(
  repo: PoliciesRepository = policiesRepository,
  audit: AuditService = auditService,
) {
  const record = (
    action: Parameters<typeof recordAudit>[1],
    id: string,
    actorId: string,
    meta: RequestMeta,
    t: Transaction,
    change: Parameters<typeof recordAudit>[7],
  ) => recordAudit(audit, action, 'attendance_policy', id, actorId, meta, t, change);

  const periodsOf = (rows: PolicyDto[]): PolicyPeriod[] =>
    rows.map((p) => ({ validFrom: p.validFrom, validTo: p.validTo, policy: toEnginePolicy(p) }));

  return {
    list: () => repo.list(),

    async get(id: string): Promise<PolicyDto> {
      const p = await repo.get(id);
      if (!p) throw notFound('Attendance policy');
      return p;
    },

    /** The policy in force on `date`. The seeded v1 starts 2000-01-01, so a gap is a data error. */
    async forDate(date: string): Promise<AttendancePolicy> {
      const [row] = await repo.activeInRange(date, date);
      if (!row) {
        throw new AppError(422, 'NO_ACTIVE_POLICY', `No active attendance policy covers ${date}`);
      }
      return toEnginePolicy(row);
    },

    /**
     * The activated versions touching `[from, to]`, oldest first, each with its dates; pick one
     * per day with `policyOn`. Versions never overlap, so each date has at most one.
     */
    async forRange(from: string, to: string): Promise<PolicyPeriod[]> {
      return periodsOf(await repo.activeInRange(from, to));
    },

    /** Creates an inactive version (the next number); it governs nothing until activated. */
    async create(input: CreatePolicyInput, actorId: string, meta: RequestMeta): Promise<PolicyDto> {
      try {
        return await sequelize.transaction(async (t) => {
          await repo.lockNumbering(t);
          const after = await repo.insert({ ...input, validTo: input.validTo ?? null }, actorId, t);
          await record('attendance_policy.created', after.id, actorId, meta, t, { after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /** Only a version that is not yet active can be edited. */
    async update(
      id: string,
      input: UpdatePolicyInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PolicyDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await repo.get(id, t, true);
          if (!before) throw notFound('Attendance policy');
          if (before.active) {
            throw new AppError(
              409,
              'INVALID_STATE',
              'An active attendance policy cannot be edited; create a new version',
            );
          }
          const { rowVersion, ...changes } = input;
          if ((changes.ndStart ?? before.ndStart) === (changes.ndEnd ?? before.ndEnd)) {
            throw invalid('ndStart and ndEnd must differ');
          }
          const validFrom = changes.validFrom ?? before.validFrom;
          const validTo = changes.validTo === undefined ? before.validTo : changes.validTo;
          if (validTo !== null && validTo < validFrom) {
            throw invalid('validTo must not be before validFrom');
          }
          const after = await repo.update(id, rowVersion, changes, actorId, t);
          if (!after) throw staleVersion();
          await record('attendance_policy.updated', id, actorId, meta, t, { before, after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /**
     * Activates a version (`attendance_policy:manage`, audited; no second approver, Decision 6).
     * An open-ended activation closes the previous open-ended version the day before
     * (`valid_to = valid_from - 1`) in the same transaction. Any other overlap with an activated
     * version is `409 POLICY_OVERLAP`. Recomputes the unlocked records the version governs.
     */
    async activate(
      id: string,
      input: ActivatePolicyInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PolicyDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await repo.get(id, t, true);
          if (!before) throw notFound('Attendance policy');
          if (input.rowVersion !== undefined && input.rowVersion !== before.rowVersion)
            throw staleVersion();
          if (before.active) {
            throw new AppError(409, 'INVALID_STATE', 'The policy version is already active');
          }
          // A bounded activation never closes anything (it would leave a gap after its end), so one
          // inside an open-ended active version is 409 POLICY_OVERLAP from the exclusion constraint.
          const closed =
            before.validTo === null
              ? await repo.closeOpenEnded(before.validFrom, actorId, t)
              : null;
          const after = await repo.activate(id, actorId, t);
          await record('attendance_policy.activated', id, actorId, meta, t, {
            before,
            after: { ...after, closedVersion: closed?.version ?? null },
          });
          if (closed) {
            await record('attendance_policy.closed', closed.id, actorId, meta, t, {
              after: { version: closed.version, validTo: closed.validTo },
              reason: `closed by activation of version ${after.version}`,
            });
          }
          await attendanceRecompute.enqueueForWindow(
            {
              from: after.validFrom,
              to: after.validTo,
              allEmployees: true,
              reason: 'attendance_policy.activated',
            },
            t,
          );
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },
  };
}
export type PoliciesService = ReturnType<typeof createPoliciesService>;
export const policiesService = createPoliciesService();
