import type {
  ActivatePayRuleInput,
  CreatePayRuleInput,
  RetirePayRuleInput,
  UpdatePayRuleInput,
} from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { dbCode, invalid, notFound, recordAudit, staleVersion } from './audit-record.ts';
import type { PayRuleDto, PayRuleStatus } from './holidays.models.ts';
import { payRulesRepository, type PayRulesRepository } from './holidays.repository.ts';

function mapDbError(err: unknown): unknown {
  switch (dbCode(err)) {
    case '23P01':
      return new AppError(
        409,
        'POLICY_OVERLAP',
        'The dates overlap another active holiday pay rule version',
      );
    case '23505':
      return new AppError(409, 'CONFLICT', 'That rule version number already exists');
    case '23514':
      return invalid('The holiday pay rule fields are not valid');
    default:
      return err;
  }
}

const notDraft = () =>
  new AppError(409, 'INVALID_STATE', 'Only a draft holiday pay rule can be changed');

/**
 * Holiday pay multipliers (doc 07 section 5) as maker-checker versions: whoever created a draft
 * cannot activate it (`409 SAME_AUTHOR`). Nothing reads a multiplier in Phase 4.
 */
export function createPayRulesService(
  repo: PayRulesRepository = payRulesRepository,
  audit: AuditService = auditService,
) {
  const record = (
    action: Parameters<typeof recordAudit>[1],
    id: string,
    actorId: string,
    meta: RequestMeta,
    t: Transaction,
    change: Parameters<typeof recordAudit>[7],
  ) => recordAudit(audit, action, 'holiday_pay_rule', id, actorId, meta, t, change);

  return {
    list: (status?: PayRuleStatus) => repo.list(status),

    async get(id: string): Promise<PayRuleDto> {
      const r = await repo.get(id);
      if (!r) throw notFound('Holiday pay rule');
      return r;
    },

    /** Creates the next version as a DRAFT owned by the caller. */
    async create(
      input: CreatePayRuleInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PayRuleDto> {
      try {
        return await sequelize.transaction(async (t) => {
          await repo.lockNumbering(t);
          const after = await repo.insert({ ...input, validTo: input.validTo ?? null }, actorId, t);
          await record('holiday_pay_rule.created', after.id, actorId, meta, t, { after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    async update(
      id: string,
      input: UpdatePayRuleInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PayRuleDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await repo.get(id, t, true);
          if (!before) throw notFound('Holiday pay rule');
          if (before.status !== 'DRAFT') throw notDraft();
          const { rowVersion, ...changes } = input;
          const validFrom = changes.validFrom ?? before.validFrom;
          const validTo = changes.validTo === undefined ? before.validTo : changes.validTo;
          if (validTo !== null && validTo < validFrom) {
            throw invalid('validTo must not be before validFrom');
          }
          const after = await repo.update(id, rowVersion, changes, actorId, t);
          if (!after) throw staleVersion();
          await record('holiday_pay_rule.updated', id, actorId, meta, t, { before, after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /**
     * Activates a DRAFT: `409 SAME_AUTHOR` when the actor created or edited it, `409 POLICY_OVERLAP` when its
     * dates overlap an ACTIVE version (a bounded activation never closes anything, so it cannot sit
     * inside an open-ended active version: that avoids gaps after its end). An open-ended activation closes the previous open-ended
     * ACTIVE version the day before. The checker confirms the source reference.
     */
    async activate(
      id: string,
      actorId: string,
      input: Pick<ActivatePayRuleInput, 'sourceReference'> & {
        verifiedAgainstSource?: boolean | undefined;
        rowVersion?: number | undefined;
      },
      meta: RequestMeta = { correlationId: 'service' },
    ): Promise<PayRuleDto> {
      try {
        return await sequelize.transaction(async (t) => {
          const before = await repo.get(id, t, true);
          if (!before) throw notFound('Holiday pay rule');
          if (before.status !== 'DRAFT') throw notDraft();
          if (before.createdBy === actorId || before.editorIds.includes(actorId)) {
            throw new AppError(
              409,
              'SAME_AUTHOR',
              'A holiday pay rule must be activated by someone who neither created nor edited it',
            );
          }
          if (input.rowVersion !== undefined && input.rowVersion !== before.rowVersion) {
            throw staleVersion();
          }
          // The service is callable without the route's schema: re-check the confirmation here.
          if (
            input.verifiedAgainstSource !== true ||
            input.sourceReference.trim().length < 10 ||
            /not validated/i.test(input.sourceReference) ||
            input.sourceReference.trim() === before.sourceReference.trim()
          ) {
            throw invalid(
              'Activation needs a new source reference (10+ characters, not the NOT VALIDATED marker) and verifiedAgainstSource: true',
            );
          }
          const closed =
            before.validTo === null
              ? await repo.closeOpenEnded(before.validFrom, actorId, t)
              : null;
          const after = await repo.activate(id, input.sourceReference, actorId, t);
          await record('holiday_pay_rule.activated', id, actorId, meta, t, {
            before,
            after: { ...after, closedVersion: closed?.version ?? null },
            reason: `source reference changed from '${before.sourceReference}' to '${after.sourceReference}'`,
          });
          if (closed) {
            await record('holiday_pay_rule.closed', closed.id, actorId, meta, t, {
              after: { version: closed.version, validTo: closed.validTo },
              reason: `closed by activation of version ${after.version}`,
            });
          }
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    /** Retires an ACTIVE version; it stays on record but governs nothing. */
    async retire(
      id: string,
      input: RetirePayRuleInput,
      actorId: string,
      meta: RequestMeta,
    ): Promise<PayRuleDto> {
      return sequelize.transaction(async (t) => {
        const before = await repo.get(id, t, true);
        if (!before) throw notFound('Holiday pay rule');
        if (before.status !== 'ACTIVE') {
          throw new AppError(
            409,
            'INVALID_STATE',
            'Only an active holiday pay rule can be retired',
          );
        }
        if (input.rowVersion !== undefined && input.rowVersion !== before.rowVersion) {
          throw staleVersion();
        }
        const after = await repo.retire(id, actorId, t);
        await record('holiday_pay_rule.retired', id, actorId, meta, t, {
          before,
          after,
          ...(input.reason && { reason: input.reason }),
        });
        return after;
      });
    },
  };
}
export type PayRulesService = ReturnType<typeof createPayRulesService>;
export const payRulesService = createPayRulesService();
