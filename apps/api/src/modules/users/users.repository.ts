import type { RoleCode } from '@careview/shared';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});

export type UserStatus = 'ACTIVE' | 'DISABLED';

/** A user row with its role codes. Never carries hashes or secrets. */
export interface UserRow {
  id: string;
  email: string;
  status: UserStatus;
  employee_id: string | null;
  mfa_enabled: boolean;
  last_login_at: Date | null;
  version: number;
  roles: RoleCode[];
}

const SELECT_USER = `
  SELECT u.id, u.email, u.status, u.employee_id, u.mfa_enabled, u.last_login_at, u.version,
         COALESCE((SELECT array_agg(r.code ORDER BY r.code) FROM user_roles ur
                   JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '{}') AS roles
  FROM users u`;

/**
 * Escapes LIKE wildcards so user input matches literally. Used with `ESCAPE '!'` (a backslash
 * escape would need care in both SQL literals and Sequelize's replacement parser).
 */
export function escapeLike(s: string): string {
  return s.replace(/[!%_]/g, (c) => `!${c}`);
}

export interface UserListFilters {
  q?: string | undefined;
  status?: UserStatus | undefined;
}

export interface NewUser {
  email: string;
  passwordHash: string;
  employeeId: string | null;
  createdBy: string;
}

export const usersRepository = {
  async findById(id: string, transaction?: Transaction): Promise<UserRow | null> {
    const rows = await sequelize.query<UserRow>(`${SELECT_USER} WHERE u.id = :id`, {
      replacements: { id },
      type: QueryTypes.SELECT,
      ...tx(transaction),
    });
    return rows[0] ?? null;
  },

  /** Row-locks the user for the rest of the transaction. Returns false if it does not exist. */
  async lock(id: string, transaction: Transaction): Promise<boolean> {
    const rows = await sequelize.query('SELECT id FROM users WHERE id = :id FOR UPDATE', {
      replacements: { id },
      type: QueryTypes.SELECT,
      transaction,
    });
    return rows.length === 1;
  },

  async list(
    filters: UserListFilters,
    page: number,
    pageSize: number,
  ): Promise<{ rows: UserRow[]; total: number }> {
    const where: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (filters.q !== undefined) {
      where.push(`u.email::text ILIKE :q ESCAPE '!'`);
      replacements.q = `%${escapeLike(filters.q)}%`;
    }
    if (filters.status !== undefined) {
      where.push('u.status = :status');
      replacements.status = filters.status;
    }
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const [count] = await sequelize.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM users u ${clause}`,
      { replacements, type: QueryTypes.SELECT },
    );
    const rows = await sequelize.query<UserRow>(
      `${SELECT_USER} ${clause} ORDER BY u.email LIMIT :limit OFFSET :offset`,
      {
        replacements: { ...replacements, limit: pageSize, offset: (page - 1) * pageSize },
        type: QueryTypes.SELECT,
      },
    );
    return { rows, total: count?.n ?? 0 };
  },

  /**
   * Inserts the user (status ACTIVE, not yet activated). Unique violations surface as Sequelize
   * errors.
   */
  async insert(u: NewUser, transaction: Transaction): Promise<string> {
    const [row] = await sequelize.query<{ id: string }>(
      `INSERT INTO users
         (email, password_hash, status, activated_at, employee_id, created_by, updated_by)
       VALUES (:email, :passwordHash, 'ACTIVE', NULL, :employeeId, :createdBy, :createdBy)
       RETURNING id`,
      { replacements: { ...u }, type: QueryTypes.SELECT, transaction },
    );
    return row!.id;
  },

  /**
   * Applies the edit only if `version` is still current, and increments it. Returns false when
   * the row is missing or the version is stale.
   */
  async updateProfile(
    id: string,
    version: number,
    changes: { email?: string; employeeId?: string | null },
    updatedBy: string,
    transaction: Transaction,
  ): Promise<boolean> {
    const sets: string[] = [];
    if (changes.email !== undefined) sets.push('email = :email');
    if (changes.employeeId !== undefined) sets.push('employee_id = :employeeId');
    const rows = await sequelize.query(
      `UPDATE users SET ${[...sets, 'version = version + 1', 'updated_by = :updatedBy', 'updated_at = now()'].join(', ')}
       WHERE id = :id AND version = :version RETURNING id`,
      {
        replacements: {
          id,
          version,
          updatedBy,
          email: changes.email ?? null,
          employeeId: changes.employeeId ?? null,
        },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows.length === 1;
  },

  async setStatus(
    id: string,
    status: UserStatus,
    updatedBy: string,
    transaction: Transaction,
  ): Promise<void> {
    await sequelize.query(
      // Enabling also clears any lockout state: this is the admin unlock.
      `UPDATE users SET status = :status, version = version + 1, updated_by = :updatedBy,
         failed_attempts = CASE WHEN :status = 'ACTIVE' THEN 0 ELSE failed_attempts END,
         locked_until = CASE WHEN :status = 'ACTIVE' THEN NULL ELSE locked_until END,
         updated_at = now() WHERE id = :id`,
      { replacements: { id, status, updatedBy }, transaction },
    );
  },

  async bumpVersion(id: string, updatedBy: string, transaction: Transaction): Promise<void> {
    await sequelize.query(
      `UPDATE users SET version = version + 1, updated_by = :updatedBy, updated_at = now()
       WHERE id = :id`,
      { replacements: { id, updatedBy }, transaction },
    );
  },

  /** Sets the first password, marks the account activated and clears any lockout state. */
  async activate(
    id: string,
    passwordHash: string,
    at: Date,
    transaction: Transaction,
  ): Promise<void> {
    await sequelize.query(
      `UPDATE users SET password_hash = :passwordHash, activated_at = :at, version = version + 1,
         failed_attempts = 0, locked_until = NULL, updated_at = now()
       WHERE id = :id`,
      { replacements: { id, passwordHash, at }, transaction },
    );
  },

  async insertActivationToken(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
    createdBy: string,
    transaction: Transaction,
  ): Promise<void> {
    await sequelize.query(
      `INSERT INTO user_activation_tokens (user_id, token_hash, expires_at, created_by)
       VALUES (:userId, :tokenHash, :expiresAt, :createdBy)`,
      { replacements: { userId, tokenHash, expiresAt, createdBy }, transaction },
    );
  },

  /**
   * Marks the token used if it is unused and unexpired, atomically, so a token works once even
   * under concurrent use. Returns the token's user id, or null.
   */
  async consumeActivationToken(
    tokenHash: string,
    at: Date,
    transaction: Transaction,
  ): Promise<string | null> {
    const rows = await sequelize.query<{ user_id: string }>(
      `UPDATE user_activation_tokens SET used_at = :at
       WHERE token_hash = :tokenHash AND used_at IS NULL AND expires_at > :at
       RETURNING user_id`,
      { replacements: { tokenHash, at }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0]?.user_id ?? null;
  },
};

export type UsersRepository = typeof usersRepository;
