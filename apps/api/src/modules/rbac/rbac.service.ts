import type { PermissionKey, RoleCode } from '@careview/shared';
import { LRUCache } from 'lru-cache';
import type { Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';
import { auditService, type AuditService } from '../audit/index.ts';
import { authRepository } from '../auth/auth.repository.ts';
import type { RequestMeta } from '../auth/auth.service.ts';
import { usersRepository } from '../users/users.repository.ts';
import { rbacRepository, type RbacRepository } from './rbac.repository.ts';

export const PERMISSION_CACHE_TTL_MS = 30 * 1000;
/** Active Super Admins that must remain after a change that removes one. */
export const MIN_SUPER_ADMINS = 2;

export interface RbacServiceOptions {
  audit?: AuditService;
  repo?: RbacRepository;
}

export const privilegeEscalation = (message: string) =>
  new AppError(422, 'PRIVILEGE_ESCALATION', message);

export function createRbacService(opts: RbacServiceOptions = {}) {
  const audit = opts.audit ?? auditService;
  const repo = opts.repo ?? rbacRepository;

  /**
   * userId -> effective permissions, for 30 s. Per process: another API process keeps its own
   * entry until it expires (sessions of an affected user are revoked anyway).
   */
  const cache = new LRUCache<string, ReadonlySet<PermissionKey>>({
    max: 10_000,
    ttl: PERMISSION_CACHE_TTL_MS,
  });
  /**
   * Bumped on every invalidation, so a database read that started before the invalidation does
   * not put stale permissions back into the cache.
   */
  const generation = new Map<string, number>();

  function invalidate(userId: string): void {
    generation.set(userId, (generation.get(userId) ?? 0) + 1);
    cache.delete(userId);
  }

  /**
   * Rejects a change that takes `targetUserId` out of the active Super Admins when fewer than
   * MIN_SUPER_ADMINS would remain. The caller must already hold `lockSuperAdmins` in
   * `transaction`. While there are fewer than two (bootstrap), adding is always allowed and
   * removing the only one is rejected, which the same rule covers.
   */
  async function assertCanRemoveSuperAdmin(
    targetUserId: string,
    transaction: Transaction,
  ): Promise<void> {
    if (!(await repo.isActiveSuperAdmin(targetUserId, transaction))) return;
    const remaining = (await repo.countActiveSuperAdmins(transaction)) - 1;
    if (remaining < MIN_SUPER_ADMINS) {
      throw new AppError(
        422,
        'MIN_SUPER_ADMINS',
        `At least ${MIN_SUPER_ADMINS} active Super Admins are required`,
      );
    }
  }

  /**
   * "Cannot grant what you don't hold": every permission carried by `roles` must be one the actor
   * holds. Reads the actor's permissions from the database (not the cache).
   */
  async function assertCanGrant(
    actorId: string,
    roles: readonly RoleCode[],
    transaction?: Transaction,
  ): Promise<void> {
    const [held, granted] = await Promise.all([
      repo.permissionKeys(actorId, transaction),
      repo.permissionKeysOfRoles(roles, transaction),
    ]);
    const heldSet = new Set(held);
    if (!granted.every((p) => heldSet.has(p))) {
      throw privilegeEscalation('You cannot grant permissions you do not hold');
    }
  }

  return {
    invalidate,
    assertCanGrant,
    assertCanRemoveSuperAdmin,
    lockSuperAdmins: (transaction: Transaction) => repo.lockSuperAdmins(transaction),

    /** Union of the permissions of the user's roles, cached for 30 s per user. */
    async getEffectivePermissions(userId: string): Promise<Set<PermissionKey>> {
      const cached = cache.get(userId);
      if (cached) return new Set(cached);
      const gen = generation.get(userId) ?? 0;
      const keys = new Set(await repo.permissionKeys(userId));
      if ((generation.get(userId) ?? 0) === gen) cache.set(userId, keys);
      return new Set(keys);
    },

    /** Empties the permission cache (tests). */
    clearCache(): void {
      cache.clear();
      generation.clear();
    },

    roleCodes: (userId: string) => repo.roleCodes(userId),
    listRoles: () => repo.listRoles(),

    /**
     * Replaces the target's roles. Safeguards: no self change, no granting permissions the actor
     * does not hold, the Super Admin minimum. Revokes all of the target's sessions and audits
     * `user.roles_changed`, all in one transaction.
     */
    async assignRoles(
      actorId: string,
      targetUserId: string,
      roles: RoleCode[],
      reason: string,
      meta: RequestMeta = { correlationId: 'internal' },
    ): Promise<{ roles: RoleCode[] }> {
      if (actorId === targetUserId) throw privilegeEscalation('You cannot change your own roles');
      const next = [...new Set(roles)].sort();
      await sequelize.transaction(async (transaction) => {
        await repo.lockSuperAdmins(transaction);
        if (!(await usersRepository.lock(targetUserId, transaction))) {
          throw new AppError(404, 'NOT_FOUND', 'User not found');
        }
        await assertCanGrant(actorId, next, transaction);
        const before = await repo.roleCodes(targetUserId, transaction);
        if (!next.includes('SUPER_ADMIN')) {
          await assertCanRemoveSuperAdmin(targetUserId, transaction);
        }
        await repo.replaceRoles(targetUserId, next, actorId, transaction);
        await usersRepository.bumpVersion(targetUserId, actorId, transaction);
        const revokedSessionIds = await authRepository.revokeAllForUser(
          targetUserId,
          'roles_changed',
          new Date(),
          transaction,
        );
        await audit.record(
          {
            action: 'user.roles_changed',
            resourceType: 'user',
            resourceId: targetUserId,
            actorUserId: actorId,
            actorIp: meta.ip,
            correlationId: meta.correlationId,
            reason,
            before: { roles: before },
            after: { roles: next, revokedSessionIds },
          },
          { transaction },
        );
      });
      // After commit, so a concurrent read cannot cache the pre-change permissions.
      invalidate(targetUserId);
      return { roles: next };
    },
  };
}

export type RbacService = ReturnType<typeof createRbacService>;

/** The process-wide instance: `requirePermission` and the user admin share its cache. */
export const rbacService: RbacService = createRbacService();
