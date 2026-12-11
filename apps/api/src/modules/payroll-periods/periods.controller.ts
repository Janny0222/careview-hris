import {
  createPeriodSchema,
  listPeriodsQuerySchema,
  updatePeriodSchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { PeriodsService } from './periods.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

export function periodsController(service: PeriodsService) {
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

  return { list, create, update };
}
