import {
  activateSchema,
  assignRolesSchema,
  createUserSchema,
  listUsersQuerySchema,
  updateUserSchema,
  userStatusChangeSchema,
} from '@careview/validation';
import type { Request, RequestHandler } from 'express';
import { z } from 'zod';
import { getAuditContext } from '../../middleware/audit-context.ts';
import { AppError } from '../../utils/app-error.ts';
import { parseOrThrow } from '../../utils/validate.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import type { RbacService } from '../rbac/rbac.service.ts';
import type { UsersService } from './users.service.ts';

const idParam = z.object({ id: z.uuid() });

function meta(req: Request): RequestMeta {
  const { actorIp, correlationId } = getAuditContext(req);
  return { ip: actorIp, userAgent: req.get('user-agent'), correlationId };
}

function actorId(req: Request): string {
  if (!req.auth) throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  return req.auth.userId;
}

/**
 * An id that is not a uuid cannot exist: 404 rather than a database cast error. Lowercased, the
 * form Postgres returns, so self checks, cache keys and audit ids cannot be dodged by case.
 */
function targetId(req: Request): string {
  const parsed = idParam.safeParse(req.params);
  if (!parsed.success) throw new AppError(404, 'NOT_FOUND', 'User not found');
  return parsed.data.id.toLowerCase();
}

export function usersController(users: UsersService, rbac: RbacService) {
  const list: RequestHandler = async (req, res) => {
    res.json(await users.list(parseOrThrow(listUsersQuerySchema, req.query)));
  };

  const create: RequestHandler = async (req, res) => {
    const input = parseOrThrow(createUserSchema, req.body);
    const { user, activationLink, activationToken } = await users.create(
      actorId(req),
      input,
      meta(req),
    );
    // Every environment: HR shares the one-time link (shown once) until email lands in Phase 9.
    res.status(201).json({ user, activationLink, activationToken });
  };

  const update: RequestHandler = async (req, res) => {
    const id = targetId(req);
    const input = parseOrThrow(updateUserSchema, req.body);
    res.json({ user: await users.update(actorId(req), id, input, meta(req)) });
  };

  const disable: RequestHandler = async (req, res) => {
    const id = targetId(req);
    const { reason } = parseOrThrow(userStatusChangeSchema, req.body);
    res.json({ user: await users.disable(actorId(req), id, reason, meta(req)) });
  };

  const enable: RequestHandler = async (req, res) => {
    const id = targetId(req);
    const { reason } = parseOrThrow(userStatusChangeSchema, req.body);
    res.json({ user: await users.enable(actorId(req), id, reason, meta(req)) });
  };

  const assignRoles: RequestHandler = async (req, res) => {
    const id = targetId(req);
    const { roles, reason } = parseOrThrow(assignRolesSchema, req.body);
    res.json(await rbac.assignRoles(actorId(req), id, roles, reason, meta(req)));
  };

  const revokeSessions: RequestHandler = async (req, res) => {
    const id = targetId(req);
    res.json({ revoked: await users.revokeSessions(actorId(req), id, meta(req)) });
  };

  const listRoles: RequestHandler = async (_req, res) => {
    const rows = await rbac.listRoles();
    const data = rows.map((r) => ({
      code: r.code,
      name: r.name,
      isSystem: r.is_system,
      permissions: r.permissions,
    }));
    res.json({ data, meta: { page: 1, pageSize: data.length, total: data.length } });
  };

  /** Public. Sets the password; does not log in. */
  const activate: RequestHandler = async (req, res) => {
    await users.activate(parseOrThrow(activateSchema, req.body), meta(req));
    res.status(204).end();
  };

  return {
    list,
    create,
    update,
    disable,
    enable,
    assignRoles,
    revokeSessions,
    listRoles,
    activate,
  };
}
