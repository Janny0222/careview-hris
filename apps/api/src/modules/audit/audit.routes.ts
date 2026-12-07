import { Router } from 'express';
import { listAuditLogs } from './audit.controller.ts';
import { auditService, type AuditService } from './audit.service.ts';

/**
 * Not mounted by createApp: Task 9 mounts it at `/api/v1/audit-logs` behind authentication and
 * `requirePermission('audit:read')`.
 */
export function auditRoutes(service: AuditService = auditService): Router {
  const router = Router();
  router.get('/', listAuditLogs(service));
  return router;
}
