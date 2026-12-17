import {
  approveAttendanceSchema,
  createPeriodSchema,
  reopenAttendanceSchema,
  listPeriodsQuerySchema,
  updatePeriodSchema,
  uuidSchema,
  type ApproveAttendanceInput,
  type ReopenAttendanceInput,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { PeriodDto } from './periods.models.ts';
import type { PeriodsService } from './periods.service.ts';

/**
 * Period attendance approval lives in the attendance module (it processes records); it is
 * injected here so this module never imports attendance code (which imports this one).
 */
export interface PeriodApproval {
  requestApproval(
    periodId: string,
    input: ApproveAttendanceInput,
    actorId: string,
    meta: RequestMeta,
  ): Promise<{ jobId: string }>;
  reopen(
    periodId: string,
    input: ReopenAttendanceInput,
    actorId: string,
    meta: RequestMeta,
  ): Promise<PeriodDto>;
}

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

export function periodsController(service: PeriodsService, approval: PeriodApproval) {
  const list: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listPeriodsQuerySchema, req.query);
    res.json({ data: await service.list(query) });
  };

  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createPeriodSchema, req.body);
    res.status(201).json({ record: await service.create(input, actorId(req), meta(req)) });
  };

  const update: RequestHandler = async (req, res) => {
    const id = parseOrThrow(uuidSchema, req.params.id);
    const input = parseOrThrow(updatePeriodSchema, req.body);
    res.json({ record: await service.update(id, input, actorId(req), meta(req)) });
  };

  const approveAttendance: RequestHandler = async (req, res) => {
    const id = parseOrThrow(uuidSchema, req.params.id);
    const input = parseOrThrow(approveAttendanceSchema, req.body);
    res.status(202).json(await approval.requestApproval(id, input, actorId(req), meta(req)));
  };

  const reopenAttendance: RequestHandler = async (req, res) => {
    const id = parseOrThrow(uuidSchema, req.params.id);
    const input = parseOrThrow(reopenAttendanceSchema, req.body);
    res.json({ record: await approval.reopen(id, input, actorId(req), meta(req)) });
  };

  return { list, create, update, approveAttendance, reopenAttendance };
}
