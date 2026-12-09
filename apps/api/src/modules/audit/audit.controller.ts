import type { RequestHandler } from 'express';
import { auditListQuerySchema } from '@careview/validation';
import { AppError } from '../../utils/app-error.ts';
import type { AuditRow } from './audit.repository.ts';
import type { AuditService } from './audit.service.ts';

function toDto(r: AuditRow) {
  return {
    id: r.id,
    occurredAt: r.occurred_at.toISOString(),
    actorUserId: r.actor_user_id,
    actorIp: r.actor_ip,
    action: r.action,
    resourceType: r.resource_type,
    resourceId: r.resource_id,
    reason: r.reason,
    before: r.before,
    after: r.after,
    correlationId: r.correlation_id,
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

export function listAuditLogs(service: AuditService): RequestHandler {
  return async (req, res) => {
    const parsed = auditListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid query parameters', parsed.error.issues);
    }
    const { page, pageSize, ...filters } = parsed.data;
    const { rows, total } = await service.list(filters, page, pageSize);
    res.json({ data: rows.map(toDto), meta: { page, pageSize, total } });
  };
}
