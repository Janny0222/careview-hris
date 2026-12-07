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
   * Reserves a password attempt before the (slow) verify, atomically. It counts as a failure until
   * a correct password resets the counter, so parallel guesses are bounded: once
   * MAX_FAILED_ATTEMPTS are reserved or failed, or the account is locked, no row is returned and
   * the caller must refuse. An attempt after an expired lock restarts the counter at 1.
   * Returns the attempt number, or null when the attempt is refused.
   */
  async reserveAttempt(userId: string, at: Date): Promise<number | null> {
    const rows = await sequelize.query<{ failed_attempts: number }>(
      `UPDATE users SET
         failed_attempts = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE failed_attempts + 1 END,
         locked_until = NULL,
         updated_at = now()
       WHERE id = :userId
         AND ((locked_until IS NOT NULL AND locked_until <= :at)
              OR (locked_until IS NULL AND failed_attempts < :max))
       RETURNING failed_attempts`,
      { replacements: { userId, at, max: MAX_FAILED_ATTEMPTS }, type: QueryTypes.SELECT },
    );
    return rows[0]?.failed_attempts ?? null;
  },

  /**
   * A reserved attempt failed. Locks the account once MAX_FAILED_ATTEMPTS have failed in a row;
   * the count guard means a correct password that reset the counter meanwhile wins.
   */
  async lockIfExhausted(userId: string, lockUntil: Date): Promise<void> {
    await sequelize.query(
      `UPDATE users SET locked_until = :lockUntil, updated_at = now()
       WHERE id = :userId AND failed_attempts >= :max AND locked_until IS NULL`,
      { replacements: { userId, lockUntil, max: MAX_FAILED_ATTEMPTS } },
    );
  },

  /**
   * A correct password resets the counter, but only if the account is not locked right now (a
   * lock may have landed while the password was being verified). Returns false when locked; the
   * caller must then refuse and create no session. `lastLoginAt` is set once a session exists.
   */
  async resetAttemptsUnlessLocked(
    userId: string,
    at: Date,
    lastLoginAt: Date | null,
    transaction?: Transaction,
  ): Promise<boolean> {
    const rows = await sequelize.query<{ id: string }>(
      `UPDATE users SET
         failed_attempts = 0,
         locked_until = NULL,
         last_login_at = COALESCE(:lastLoginAt, last_login_at),
         updated_at = now()
       WHERE id = :userId AND (locked_until IS NULL OR locked_until <= :at)
       RETURNING id`,
      {
        replacements: { userId, at, lastLoginAt },
        type: QueryTypes.SELECT,
        ...(transaction && { transaction }),
      },
    );
    return rows.length === 1;
  },

  /**
   * Gives back the reservation taken by `reserveAttempt` (counter minus one, floor 0) without
   * clearing earlier failures. Returns false when the account is locked right now.
   */
  async releaseReservation(userId: string, at: Date): Promise<boolean> {
    const rows = await sequelize.query<{ id: string }>(
      `UPDATE users SET failed_attempts = GREATEST(failed_attempts - 1, 0), updated_at = now()
       WHERE id = :userId AND (locked_until IS NULL OR locked_until <= :at)
       RETURNING id`,
      { replacements: { userId, at }, type: QueryTypes.SELECT },
    );
    return rows.length === 1;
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

  /** Returns whether this call revoked the session (false if it was already revoked). */
  async revoke(id: string, reason: string, now: Date, transaction?: Transaction): Promise<boolean> {
    const [count] = await Session.update(
      { revokedAt: now, revokeReason: reason },
      { where: { id, revokedAt: null }, transaction },
    );
    return count === 1;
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

  /** Revokes every active session of a user. Returns the revoked session ids. */
  async revokeAllForUser(
    userId: string,
    reason: string,
    now: Date,
    transaction: Transaction,
  ): Promise<string[]> {
    const [, rows] = await Session.update(
      { revokedAt: now, revokeReason: reason },
      { where: { userId, revokedAt: null }, returning: true, transaction },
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
