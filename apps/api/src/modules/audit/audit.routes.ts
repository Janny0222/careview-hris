import type { RouteTable } from '../../routes/route-binder.ts';
import { listAuditLogs } from './audit.controller.ts';
import { auditService, type AuditService } from './audit.service.ts';

/** Mounted by createApp at `/api/v1/audit-logs`; routeRegistry requires `audit:read`. */
export function auditRoutes(r: RouteTable, service: AuditService = auditService): void {
  r.get('/', listAuditLogs(service));
}
