import type { PermissionKey, RoleCode } from '@careview/shared';
import { Op, QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { User } from '../users/users.models.ts';
import { Session, type SessionScope } from './auth.models.ts';

export const MAX_FAILED_ATTEMPTS = 5;

export interface NewSession {
  userId: string;
  refreshTokenHash: string;
  familyId: string;
  expiresAt: Date;
  lastUsedAt: Date;
  scope: SessionScope;
  ip: string | null;
  userAgent: string | null;
}

export const authRepository = {
  findUserByEmail(email: string): Promise<User | null> {
    // email is citext, so this match is case-insensitive.
    return User.findOne({ where: { email } });
  },

  findUserById(id: string): Promise<User | null> {
    return User.findByPk(id);
  },

  async roleCodes(userId: string): Promise<RoleCode[]> {
    const rows = await sequelize.query<{ code: RoleCode }>(
      `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = :userId ORDER BY r.code`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    return rows.map((r) => r.code);
  },

  /** Union of the permissions granted by all of the user's roles. */
  async permissionKeys(userId: string): Promise<PermissionKey[]> {
    const rows = await sequelize.query<{ key: PermissionKey }>(
      `SELECT DISTINCT p.key FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE ur.user_id = :userId ORDER BY p.key`,
      { replacements: { userId }, type: QueryTypes.SELECT },
    );
    return rows.map((r) => r.key);
  },

  /**
   * Atomically counts a failed password. Reaching MAX_FAILED_ATTEMPTS (or failing again after a
   * lock expired, since the counter only resets on a correct password) locks until `lockUntil`.
   */
  async recordFailedAttempt(userId: string, lockUntil: Date): Promise<void> {
    await sequelize.query(
      `UPDATE users SET
         failed_attempts = failed_attempts + 1,
         locked_until = CASE WHEN failed_attempts + 1 >= :max THEN :lockUntil ELSE locked_until END,
         updated_at = now()
       WHERE id = :userId`,
      { replacements: { userId, lockUntil, max: MAX_FAILED_ATTEMPTS } },
    );
  },

  /** A correct password resets the lockout counter; `lastLoginAt` is set once a session exists. */
  async recordPasswordSuccess(userId: string, lastLoginAt: Date | null): Promise<void> {
    await User.update(
      { failedAttempts: 0, lockedUntil: null, ...(lastLoginAt !== null && { lastLoginAt }) },
      { where: { id: userId } },
    );
  },

  createSession(s: NewSession, transaction: Transaction): Promise<Session> {
    return Session.create(s, { transaction });
  },

  findSessionById(id: string): Promise<Session | null> {
    return Session.findByPk(id);
  },

  findSessionByTokenHash(hash: string): Promise<Session | null> {
    return Session.findOne({ where: { refreshTokenHash: hash } });
  },

  findSessionByPreviousTokenHash(hash: string): Promise<Session | null> {
    return Session.findOne({ where: { previousTokenHash: hash } });
  },

  /**
   * Swaps the refresh token only if `oldHash` is still current, so of two concurrent rotations
   * exactly one wins. Returns whether this call won. Never touches `expires_at`.
   */
  async rotate(id: string, oldHash: string, newHash: string, now: Date): Promise<boolean> {
    const [count] = await Session.update(
      { previousTokenHash: oldHash, refreshTokenHash: newHash, rotatedAt: now, lastUsedAt: now },
      { where: { id, refreshTokenHash: oldHash, revokedAt: null } },
    );
    return count === 1;
  },

  async touch(id: string, now: Date): Promise<void> {
    await Session.update({ lastUsedAt: now }, { where: { id } });
  },

  async revoke(id: string, reason: string, now: Date, transaction?: Transaction): Promise<void> {
    await Session.update(
      { revokedAt: now, revokeReason: reason },
      { where: { id, revokedAt: null }, transaction },
    );
  },

  async revokeFamily(
    familyId: string,
    reason: string,
    now: Date,
    transaction: Transaction,
  ): Promise<string[]> {
    const [, rows] = await Session.update(
      { revokedAt: now, revokeReason: reason },
      { where: { familyId, revokedAt: null }, returning: true, transaction },
    );
    return rows.map((r) => r.id);
  },

  async revokeOthers(
    userId: string,
    keepSessionId: string,
    reason: string,
    now: Date,
    transaction: Transaction,
  ): Promise<string[]> {
    const [, rows] = await Session.update(
      { revokedAt: now, revokeReason: reason },
      {
        where: { userId, id: { [Op.ne]: keepSessionId }, revokedAt: null },
        returning: true,
        transaction,
      },
    );
    return rows.map((r) => r.id);
  },
};

export type AuthRepository = typeof authRepository;
