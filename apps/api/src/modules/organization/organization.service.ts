import type { OrgKind } from '@careview/shared';
import type { ListOrgQuery } from '@careview/validation';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import {
  organizationRepository,
  type OrganizationRepository,
  type OrgDto,
} from './organization.repository.ts';

export type { OrgDto };

/** Outcome of resolving an import reference: names are not unique, so it may be ambiguous. */
export type OrgRefResult =
  { status: 'found'; id: string } | { status: 'unknown' } | { status: 'ambiguous' };

const RESOURCE_TYPES: Record<OrgKind, string> = {
  branches: 'branch',
  departments: 'department',
  positions: 'position',
  'cost-centers': 'cost_center',
  'employment-types': 'employment_type',
};

const notFound = () => new AppError(404, 'NOT_FOUND', 'Record not found');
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
  if (code === '23505') return new AppError(409, 'CONFLICT', 'That code is already in use');
  if (code === '23503') {
    return new AppError(400, 'VALIDATION_FAILED', 'A referenced record does not exist');
  }
  return err;
}

type OrgAction = 'org.created' | 'org.updated' | 'org.archived';

export function createOrganizationService(
  repo: OrganizationRepository = organizationRepository,
  audit: AuditService = auditService,
) {
  function record(
    action: OrgAction,
    kind: OrgKind,
    actorId: string,
    meta: RequestMeta,
    transaction: Transaction,
    change: { before?: OrgDto; after: OrgDto; reason?: string },
  ) {
    return audit.record(
      {
        action,
        resourceType: RESOURCE_TYPES[kind],
        resourceId: change.after.id,
        actorUserId: actorId,
        actorIp: meta.ip,
        correlationId: meta.correlationId,
        ...(change.before && { before: change.before }),
        after: change.after,
        ...(change.reason !== undefined && { reason: change.reason }),
      },
      { transaction },
    );
  }

  return {
    list(kind: OrgKind, query: ListOrgQuery): Promise<OrgDto[]> {
      return repo.list(kind, { includeArchived: query.includeArchived ?? false, q: query.q });
    },

    /** Active records, for imports and the template. */
    listActive(kind: OrgKind): Promise<OrgDto[]> {
      return repo.list(kind, { includeArchived: false });
    },

    /** The id of the active record whose code or name matches (case-insensitive), else null. */
    resolveRef(kind: OrgKind, codeOrName: string, t?: Transaction): Promise<string | null> {
      return repo.resolveRef(kind, codeOrName, t);
    },

    /**
     * Resolve a code or name for imports. A code is unique and wins; a name matching two or more
     * live records is `ambiguous` (never silently picked).
     */
    async resolveRefStrict(
      kind: OrgKind,
      codeOrName: string,
      t?: Transaction,
    ): Promise<OrgRefResult> {
      const hits = await repo.lookupRef(kind, codeOrName, t);
      const byCode = hits.filter((h) => h.byCode);
      const pool = byCode.length > 0 ? byCode : hits;
      if (pool.length === 0) return { status: 'unknown' };
      if (pool.length > 1) return { status: 'ambiguous' };
      return { status: 'found', id: pool[0]!.id };
    },

    async create(
      kind: OrgKind,
      input: Record<string, unknown>,
      actorId: string,
      meta: RequestMeta,
    ): Promise<OrgDto> {
      try {
        return await sequelize.transaction(async (transaction) => {
          const after = await repo.insert(kind, input, actorId, transaction);
          await record('org.created', kind, actorId, meta, transaction, { after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    async update(
      kind: OrgKind,
      id: string,
      input: Record<string, unknown> & { version: number },
      actorId: string,
      meta: RequestMeta,
    ): Promise<OrgDto> {
      const { version, ...changes } = input;
      if (changes.parentId === id) {
        throw new AppError(400, 'VALIDATION_FAILED', 'A department cannot be its own parent');
      }
      try {
        return await sequelize.transaction(async (transaction) => {
          const before = await repo.lock(kind, id, transaction);
          if (!before) throw notFound();
          const after = await repo.update(kind, id, version, changes, actorId, transaction);
          if (!after) throw staleVersion();
          await record('org.updated', kind, actorId, meta, transaction, { before, after });
          return after;
        });
      } catch (err) {
        throw mapDbError(err);
      }
    },

    async archive(
      kind: OrgKind,
      id: string,
      input: { reason: string; version: number },
      actorId: string,
      meta: RequestMeta,
    ): Promise<OrgDto> {
      return sequelize.transaction(async (transaction) => {
        const before = await repo.lock(kind, id, transaction);
        if (!before) throw notFound();
        const after = await repo.archive(kind, id, input.version, actorId, transaction);
        if (!after) {
          throw before.archivedAt
            ? new AppError(409, 'CONFLICT', 'The record is already archived')
            : staleVersion();
        }
        await record('org.archived', kind, actorId, meta, transaction, {
          before,
          after,
          reason: input.reason,
        });
        return after;
      });
    },
  };
}
export type OrganizationService = ReturnType<typeof createOrganizationService>;
export const organizationService = createOrganizationService();
