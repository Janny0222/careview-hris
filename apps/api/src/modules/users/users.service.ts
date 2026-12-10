import type { RoleCode } from '@careview/shared';
import type {
  ActivateInput,
  CreateUserInput,
  ListUsersQuery,
  UpdateUserInput,
} from '@careview/validation';
import { ForeignKeyConstraintError, UniqueConstraintError } from 'sequelize';
import { env } from '../../config/env.ts';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import { authRepository } from '../auth/auth.repository.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { hashPassword } from '../auth/password.ts';
import { hashToken, randomToken } from '../auth/tokens.ts';
import { rbacRepository } from '../rbac/rbac.repository.ts';
import { rbacService, type RbacService } from '../rbac/rbac.service.ts';
import { usersRepository, type UserRow, type UsersRepository } from './users.repository.ts';

export const ACTIVATION_TTL_MS = 72 * 60 * 60 * 1000;

/**
 * The one-time activation link. The token is in the URL fragment, so it never reaches server
 * access logs or a Referer header; the web ActivatePage reads it from location.hash.
 */
export function activationLink(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/activate#token=${encodeURIComponent(token)}`;
}

export interface UserDto {
  id: string;
  email: string;
  status: 'ACTIVE' | 'DISABLED';
  roles: RoleCode[];
  employeeId: string | null;
  mfaEnabled: boolean;
  lastLoginAt: string | null;
  version: number;
}

export function toUserDto(r: UserRow): UserDto {
  return {
    id: r.id,
    email: r.email,
    status: r.status,
    roles: r.roles,
    employeeId: r.employee_id,
    mfaEnabled: r.mfa_enabled,
    lastLoginAt: r.last_login_at ? r.last_login_at.toISOString() : null,
    version: r.version,
  };
}

export interface UsersServiceOptions {
  now?: () => Date;
  audit?: AuditService;
  rbac?: RbacService;
  repo?: UsersRepository;
  /** Public web origin for activation links. Defaults to env.PUBLIC_BASE_URL. */
  publicBaseUrl?: string;
}

const notFound = () => new AppError(404, 'NOT_FOUND', 'User not found');
const invalidToken = () =>
  new AppError(400, 'INVALID_TOKEN', 'This activation link is invalid or has expired');

/** The foreign key from `users.employee_id` to `employees` (migration 0013). */
const USERS_EMPLOYEE_FK = 'users_employee_id_fk';

/**
 * Maps unique violations (email, employee_id) to 409 CONFLICT, and a violation of the
 * `users.employee_id` foreign key (an unknown employee) to 400. Any other error is rethrown.
 */
export function conflictOnUnique(err: unknown): never {
  if (err instanceof ForeignKeyConstraintError) {
    const constraint = err.index ?? (err.parent as { constraint?: string }).constraint;
    if (constraint === USERS_EMPLOYEE_FK) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Employee not found', { field: 'employeeId' });
    }
  }
  if (err instanceof UniqueConstraintError) {
    const field = Object.keys(err.fields ?? {}).includes('employee_id') ? 'employeeId' : 'email';
    throw new AppError(409, 'CONFLICT', `A user with this ${field} already exists`, { field });
  }
  throw err;
}

export function createUsersService(opts: UsersServiceOptions = {}) {
  const now = opts.now ?? (() => new Date());
  const audit = opts.audit ?? auditService;
  const rbac = opts.rbac ?? rbacService;
  const repo = opts.repo ?? usersRepository;
  const publicBaseUrl = opts.publicBaseUrl ?? env.PUBLIC_BASE_URL;

  async function load(id: string): Promise<UserDto> {
    const row = await repo.findById(id);
    if (!row) throw notFound();
    return toUserDto(row);
  }

  async function changeStatus(
    actorId: string,
    rawTargetId: string,
    status: 'ACTIVE' | 'DISABLED',
    reason: string,
    meta: RequestMeta,
  ): Promise<UserDto> {
    // Postgres matches uuids case-insensitively; compare and key by the canonical form.
    const targetId = rawTargetId.toLowerCase();
    const ctx = { actorUserId: actorId, targetUserId: targetId, correlationId: meta.correlationId };
    if (actorId === targetId) {
      throw rbac.denied(
        'PRIVILEGE_ESCALATION',
        'You cannot change the status of your own account',
        ctx,
      );
    }
    await sequelize.transaction(async (transaction) => {
      // The Super Admin lock comes first, so the count below cannot race another removal.
      await rbac.lockSuperAdmins(transaction);
      if (!(await repo.lock(targetId, transaction))) throw notFound();
      const before = (await repo.findById(targetId, transaction))!;
      if (before.status === status) {
        throw new AppError(409, 'CONFLICT', `User is already ${status.toLowerCase()}`);
      }
      if (status === 'DISABLED') await rbac.assertCanRemoveSuperAdmin(ctx, transaction);
      await repo.setStatus(targetId, status, actorId, transaction);
      const revokedSessionIds =
        status === 'DISABLED'
          ? await authRepository.revokeAllForUser(targetId, 'user_disabled', now(), transaction)
          : [];
      await audit.record(
        {
          action: status === 'DISABLED' ? 'user.disabled' : 'user.updated',
          resourceType: 'user',
          resourceId: targetId,
          actorUserId: actorId,
          actorIp: meta.ip,
          correlationId: meta.correlationId,
          reason,
          before: { status: before.status },
          after: status === 'DISABLED' ? { status, revokedSessionIds } : { status },
        },
        { transaction },
      );
    });
    rbac.invalidate(targetId);
    return load(targetId);
  }

  return {
    async list(query: ListUsersQuery) {
      const { page, pageSize, q, status } = query;
      const { rows, total } = await repo.list({ q, status }, page, pageSize);
      return {
        data: rows.map(toUserDto),
        meta: { page, pageSize, total },
      };
    },

    /**
     * Creates an ACTIVE user who cannot log in until activation (the password hash is of a random
     * value nobody knows). Returns the one-time activation token and link (in every environment:
     * HR shares the link, shown once). The token is stored only hashed.
     */
    async create(
      actorId: string,
      input: CreateUserInput,
      meta: RequestMeta,
    ): Promise<{ user: UserDto; activationToken: string; activationLink: string }> {
      const activationToken = randomToken();
      const roles = [...new Set(input.roles)].sort();
      const id = await sequelize
        .transaction(async (transaction) => {
          await rbac.assertCanGrant(
            { actorUserId: actorId, targetUserId: null, correlationId: meta.correlationId },
            roles,
            transaction,
          );
          // Hashed only after the grant check, so a refused request costs no argon2.
          const passwordHash = await hashPassword(randomToken());
          const userId = await repo.insert(
            {
              email: input.email,
              passwordHash,
              employeeId: input.employeeId ?? null,
              createdBy: actorId,
            },
            transaction,
          );
          await rbacRepository.replaceRoles(userId, roles, actorId, transaction);
          await repo.insertActivationToken(
            userId,
            hashToken(activationToken),
            new Date(now().getTime() + ACTIVATION_TTL_MS),
            actorId,
            transaction,
          );
          await audit.record(
            {
              action: 'user.created',
              resourceType: 'user',
              resourceId: userId,
              actorUserId: actorId,
              actorIp: meta.ip,
              correlationId: meta.correlationId,
              after: { email: input.email, roles, employeeId: input.employeeId ?? null },
            },
            { transaction },
          );
          return userId;
        })
        .catch(conflictOnUnique);
      return {
        user: await load(id),
        activationToken,
        activationLink: activationLink(publicBaseUrl, activationToken),
      };
    },

    async update(
      actorId: string,
      targetId: string,
      input: UpdateUserInput,
      meta: RequestMeta,
    ): Promise<UserDto> {
      const changes = {
        ...(input.email !== undefined && { email: input.email }),
        ...(input.employeeId !== undefined && { employeeId: input.employeeId }),
      };
      await sequelize
        .transaction(async (transaction) => {
          const before = await repo.findById(targetId, transaction);
          if (!before) throw notFound();
          if (!(await repo.updateProfile(targetId, input.version, changes, actorId, transaction))) {
            throw new AppError(
              409,
              'VERSION_CONFLICT',
              'This user was changed by someone else; reload and try again',
            );
          }
          await audit.record(
            {
              action: 'user.updated',
              resourceType: 'user',
              resourceId: targetId,
              actorUserId: actorId,
              actorIp: meta.ip,
              correlationId: meta.correlationId,
              before: {
                ...(changes.email !== undefined && { email: before.email }),
                ...(changes.employeeId !== undefined && { employeeId: before.employee_id }),
              },
              after: changes,
            },
            { transaction },
          );
        })
        .catch(conflictOnUnique);
      return load(targetId);
    },

    disable: (actorId: string, targetId: string, reason: string, meta: RequestMeta) =>
      changeStatus(actorId, targetId, 'DISABLED', reason, meta),

    enable: (actorId: string, targetId: string, reason: string, meta: RequestMeta) =>
      changeStatus(actorId, targetId, 'ACTIVE', reason, meta),

    /** Revokes every active session of the target. Returns how many were revoked. */
    async revokeSessions(actorId: string, targetId: string, meta: RequestMeta): Promise<number> {
      return sequelize.transaction(async (transaction) => {
        if (!(await repo.lock(targetId, transaction))) throw notFound();
        const ids = await authRepository.revokeAllForUser(
          targetId,
          'revoked_by_admin',
          now(),
          transaction,
        );
        await audit.record(
          {
            action: 'session.revoked',
            resourceType: 'user',
            resourceId: targetId,
            actorUserId: actorId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            reason: 'revoked_by_admin',
            after: { revokedSessionIds: ids },
          },
          { transaction },
        );
        return ids.length;
      });
    },

    /** Sets the password from a one-time activation token. Does not log the user in. */
    async activate(input: ActivateInput, meta: RequestMeta): Promise<void> {
      const at = now();
      await sequelize.transaction(async (transaction) => {
        // Token first: an invalid, used or expired token costs no argon2.
        const userId = await repo.consumeActivationToken(hashToken(input.token), at, transaction);
        if (!userId) throw invalidToken();
        const user = await repo.findById(userId, transaction);
        // A disabled account cannot be activated; the rollback leaves the token unused.
        if (!user || user.status !== 'ACTIVE') throw invalidToken();
        await repo.activate(userId, await hashPassword(input.password), at, transaction);
        await audit.record(
          {
            action: 'user.updated',
            resourceType: 'user',
            resourceId: userId,
            actorUserId: userId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            after: { activated: true },
          },
          { transaction },
        );
      });
    },
  };
}

export type UsersService = ReturnType<typeof createUsersService>;

export const usersService: UsersService = createUsersService();
