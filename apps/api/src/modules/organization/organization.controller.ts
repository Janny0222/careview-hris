import { ORG_KINDS, type OrgKind } from '@careview/shared';
import {
  archiveOrgSchema,
  listOrgQuerySchema,
  ORG_CREATE_SCHEMAS,
  ORG_UPDATE_SCHEMAS,
  uuidSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { OrganizationService } from './organization.service.ts';

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

/** An unknown `:kind` is a missing resource, not a validation error. */
function kindOf(req: Request): OrgKind {
  const kind = req.params.kind;
  if (!(ORG_KINDS as readonly string[]).includes(kind as string)) {
    throw new AppError(404, 'NOT_FOUND', 'Unknown organization collection');
  }
  return kind as OrgKind;
}

const idOf = (req: Request) => parseOrThrow(uuidSchema, req.params.id);

export function organizationController(service: OrganizationService) {
  const list: RequestHandler = async (req, res) => {
    const kind = kindOf(req);
    const query = parseOrThrow(listOrgQuerySchema, req.query);
    res.json({ data: await service.list(kind, query) });
  };

  const create: RequestHandler = async (req, res) => {
    const kind = kindOf(req);
    const input = parseOrThrow<Record<string, unknown>>(ORG_CREATE_SCHEMAS[kind], req.body);
    res.status(201).json({ record: await service.create(kind, input, actorId(req), meta(req)) });
  };

  const update: RequestHandler = async (req, res) => {
    const kind = kindOf(req);
    const id = idOf(req);
    const input = parseOrThrow(ORG_UPDATE_SCHEMAS[kind], req.body);
    res.json({ record: await service.update(kind, id, input, actorId(req), meta(req)) });
  };

  const archive: RequestHandler = async (req, res) => {
    const kind = kindOf(req);
    const id = idOf(req);
    const input = parseOrThrow(archiveOrgSchema, req.body);
    res.json({ record: await service.archive(kind, id, input, actorId(req), meta(req)) });
  };

  return { list, create, update, archive };
}
