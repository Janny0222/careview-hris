import {
  activatePayRuleSchema,
  activatePolicySchema,
  createHolidaySchema,
  createPayRuleSchema,
  createPolicySchema,
  listHolidaysQuerySchema,
  listPayRulesQuerySchema,
  ownHolidaysQuerySchema,
  retirePayRuleSchema,
  updateHolidaySchema,
  updatePayRuleSchema,
  updatePolicySchema,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { HolidaysService } from './holidays.service.ts';
import type { PayRulesService } from './pay-rules.service.ts';
import type { PoliciesService } from './policies.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

const idOf = (req: Request) => parseOrThrow(uuidSchema, req.params.id);

export function holidaysController(service: HolidaysService) {
  const list: RequestHandler = async (req, res) => {
    res.json({ data: await service.list(parseOrThrow(listHolidaysQuerySchema, req.query)) });
  };
  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createHolidaySchema, req.body);
    res.status(201).json({ record: await service.create(input, actorId(req), meta(req)) });
  };
  const update: RequestHandler = async (req, res) => {
    const input = parseOrThrow(updateHolidaySchema, req.body);
    res.json({ record: await service.update(idOf(req), input, actorId(req), meta(req)) });
  };
  const remove: RequestHandler = async (req, res) => {
    await service.delete(idOf(req), actorId(req), meta(req));
    res.status(204).end();
  };
  const own: RequestHandler = async (req, res) => {
    const query = parseOrThrow(ownHolidaysQuerySchema, req.query);
    res.json({ data: await service.ownHolidays(actorId(req), query) });
  };
  return { list, create, update, remove, own };
}

export function policiesController(service: PoliciesService) {
  const list: RequestHandler = async (_req, res) => {
    res.json({ data: await service.list() });
  };
  const get: RequestHandler = async (req, res) => {
    res.json({ record: await service.get(idOf(req)) });
  };
  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createPolicySchema, req.body);
    res.status(201).json({ record: await service.create(input, actorId(req), meta(req)) });
  };
  const update: RequestHandler = async (req, res) => {
    const input = parseOrThrow(updatePolicySchema, req.body);
    res.json({ record: await service.update(idOf(req), input, actorId(req), meta(req)) });
  };
  const activate: RequestHandler = async (req, res) => {
    const input = parseOrThrow(activatePolicySchema, req.body ?? {});
    res.json({ record: await service.activate(idOf(req), input, actorId(req), meta(req)) });
  };
  return { list, get, create, update, activate };
}

export function payRulesController(service: PayRulesService) {
  const list: RequestHandler = async (req, res) => {
    const query = parseOrThrow(listPayRulesQuerySchema, req.query);
    res.json({ data: await service.list(query.status) });
  };
  const get: RequestHandler = async (req, res) => {
    res.json({ record: await service.get(idOf(req)) });
  };
  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createPayRuleSchema, req.body);
    res.status(201).json({ record: await service.create(input, actorId(req), meta(req)) });
  };
  const update: RequestHandler = async (req, res) => {
    const input = parseOrThrow(updatePayRuleSchema, req.body);
    res.json({ record: await service.update(idOf(req), input, actorId(req), meta(req)) });
  };
  const activate: RequestHandler = async (req, res) => {
    const input = parseOrThrow(activatePayRuleSchema, req.body);
    res.json({
      record: await service.activate(idOf(req), actorId(req), input, meta(req)),
    });
  };
  const retire: RequestHandler = async (req, res) => {
    const input = parseOrThrow(retirePayRuleSchema, req.body ?? {});
    res.json({ record: await service.retire(idOf(req), input, actorId(req), meta(req)) });
  };
  return { list, get, create, update, activate, retire };
}
