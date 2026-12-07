import { AUDIT_ACTIONS } from '@careview/shared';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../utils/app-error.ts';
import type { AuditRow } from './audit.repository.ts';
import type { AuditService } from './audit.service.ts';

const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  action: z.enum(AUDIT_ACTIONS).optional(),
  resourceType: z.string().min(1).optional(),
  resourceId: z.string().min(1).optional(),
  actorUserId: z.uuid().optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
});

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
    const parsed = listQuery.safeParse(req.query);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Invalid query parameters', parsed.error.issues);
    }
    const { page, pageSize, ...filters } = parsed.data;
    const { rows, total } = await service.list(filters, page, pageSize);
    res.json({ data: rows.map(toDto), meta: { page, pageSize, total } });
  };
}
