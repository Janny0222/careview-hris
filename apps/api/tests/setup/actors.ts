import type { RoleCode } from '@careview/shared';
import type { Express } from 'express';
import request from 'supertest';
import { authService, hashPassword, type AuthService } from '../../src/modules/auth/index.ts';
import { Role, UserRole } from '../../src/modules/rbac/rbac.models.ts';
import { User } from '../../src/modules/users/users.models.ts';

export const PASSWORD = 'Correct-Horse-Battery-9';
const CSRF = 'test-csrf-token';

export interface Actor {
  id: string;
  email: string;
  /** Cookie header for a fresh FULL session. */
  cookie: string;
  accessToken: string;
}

let seq = 0;

/**
 * Creates an ACTIVE user with the given roles. Privileged users are marked MFA-enabled so a full
 * session is legitimate for them.
 */
export async function createUser(roles: RoleCode[], email?: string): Promise<User> {
  seq += 1;
  const user = await User.create({
    email: email ?? `user${seq}-${Date.now()}@example.test`,
    passwordHash: await hashPassword(PASSWORD),
    status: 'ACTIVE',
    mfaEnabled: roles.some((r) => r !== 'EMPLOYEE'),
  });
  for (const code of roles) {
    const role = await Role.findOne({ where: { code } });
    await UserRole.create({ userId: user.id, roleId: role!.id });
  }
  return user;
}

/** Opens a FULL session for the user directly through the auth service (no login/MFA flow). */
export async function sessionFor(
  user: { id: string; email: string },
  service: AuthService = authService,
): Promise<Actor> {
  // The roles argument only picks the session lifetime (8 h here).
  const s = await service.startSession(user.id, ['SUPER_ADMIN'], 'FULL', {
    correlationId: 'test',
  });
  return {
    id: user.id,
    email: user.email,
    accessToken: s.accessToken,
    cookie: `cv_at=${s.accessToken}; cv_rt=${s.refreshToken}; cv_csrf=${CSRF}`,
  };
}

export async function actorWith(roles: RoleCode[], service?: AuthService): Promise<Actor> {
  return sessionFor(await createUser(roles), service);
}

/** A request as `actor`, with the CSRF header set. */
export function call(
  app: Express,
  actor: Actor | null,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: object,
) {
  const m = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
  let req = request(app)[m](path).set('X-CSRF-Token', CSRF);
  req = req.set('Cookie', actor ? actor.cookie : `cv_csrf=${CSRF}`);
  return body === undefined ? req : req.send(body);
}
