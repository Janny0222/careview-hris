import type { AuditAction } from '@careview/shared';
import type { Transaction } from 'sequelize';
import { AppError } from '../../utils/app-error.ts';
import type { AuditService } from '../audit/index.ts';
import type { RequestMeta } from '../auth/auth.service.ts';

export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const staleVersion = () =>
  new AppError(
    409,
    'VERSION_CONFLICT',
    'The record was changed by someone else; reload and try again',
  );
export const invalid = (message: string) => new AppError(400, 'VALIDATION_FAILED', message);

/** Writes an audit row inside the caller's transaction (the change and its audit commit together). */
export function recordAudit(
  audit: AuditService,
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

/** The database code of a Sequelize error, if any. */
export function dbCode(err: unknown): string | undefined {
  const e = err as { parent?: { code?: string }; original?: { code?: string } };
  return e.parent?.code ?? e.original?.code;
}
