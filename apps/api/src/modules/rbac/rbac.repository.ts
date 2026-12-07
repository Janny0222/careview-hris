import type { PermissionKey, RoleCode } from '@careview/shared';
import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});

export interface RoleRow {
  code: RoleCode;
  name: string;
  is_system: boolean;
  permissions: PermissionKey[];
}

export const rbacRepository = {
  /** Union of the permissions granted by all of the user's roles. */
  async permissionKeys(userId: string, transaction?: Transaction): Promise<PermissionKey[]> {
    const rows = await sequelize.query<{ key: PermissionKey }>(
      `SELECT DISTINCT p.key FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE ur.user_id = :userId ORDER BY p.key`,
      { replacements: { userId }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows.map((r) => r.key);
  },

  /** Union of the permissions the given roles carry. */
  async permissionKeysOfRoles(
    roles: readonly RoleCode[],
    transaction?: Transaction,
  ): Promise<PermissionKey[]> {
    if (roles.length === 0) return [];
    const rows = await sequelize.query<{ key: PermissionKey }>(
      `SELECT DISTINCT p.key FROM roles r
       JOIN role_permissions rp ON rp.role_id = r.id
       JOIN permissions p ON p.id = rp.permission_id
       WHERE r.code IN (:roles) ORDER BY p.key`,
      { replacements: { roles: [...roles] }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows.map((r) => r.key);
  },

  async roleCodes(userId: string, transaction?: Transaction): Promise<RoleCode[]> {
    const rows = await sequelize.query<{ code: RoleCode }>(
      `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = :userId ORDER BY r.code`,
      { replacements: { userId }, type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows.map((r) => r.code);
  },

  /** Replaces the user's roles with `roles`. */
  async replaceRoles(
    userId: string,
    roles: readonly RoleCode[],
    grantedBy: string,
    transaction: Transaction,
  ): Promise<void> {
    await sequelize.query('DELETE FROM user_roles WHERE user_id = :userId', {
      replacements: { userId },
      transaction,
    });
    if (roles.length === 0) return;
    await sequelize.query(
      `INSERT INTO user_roles (user_id, role_id, granted_by)
       SELECT :userId, r.id, :grantedBy FROM roles r WHERE r.code IN (:roles)`,
      { replacements: { userId, grantedBy, roles: [...roles] }, transaction },
    );
  },

  async listRoles(): Promise<RoleRow[]> {
    return sequelize.query<RoleRow>(
      `SELECT r.code, r.name, r.is_system,
              COALESCE(array_agg(p.key ORDER BY p.key) FILTER (WHERE p.key IS NOT NULL), '{}')
                AS permissions
       FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
       GROUP BY r.id ORDER BY r.code`,
      { type: QueryTypes.SELECT },
    );
  },

  /**
   * Serialises every change that can remove an active Super Admin (disable, role change), so two
   * concurrent changes cannot both pass the minimum-count check. Held until the transaction ends.
   */
  async lockSuperAdmins(transaction: Transaction): Promise<void> {
    await sequelize.query("SELECT pg_advisory_xact_lock(hashtext('careview:super_admins'))", {
      transaction,
    });
  },

  /**
   * Counted Super Admins are ACTIVE and activated: a created-but-never-activated account cannot
   * log in, so it does not keep the minimum satisfied.
   */
  async isActiveSuperAdmin(userId: string, transaction: Transaction): Promise<boolean> {
    const rows = await sequelize.query<{ ok: number }>(
      `SELECT 1 AS ok FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
       WHERE u.id = :userId AND u.status = 'ACTIVE' AND u.activated_at IS NOT NULL
         AND r.code = 'SUPER_ADMIN'`,
      { replacements: { userId }, type: QueryTypes.SELECT, transaction },
    );
    return rows.length > 0;
  },

  async countActiveSuperAdmins(transaction: Transaction): Promise<number> {
    const [row] = await sequelize.query<{ n: number }>(
      `SELECT count(DISTINCT u.id)::int AS n FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
       WHERE u.status = 'ACTIVE' AND u.activated_at IS NOT NULL AND r.code = 'SUPER_ADMIN'`,
      { type: QueryTypes.SELECT, transaction },
    );
    return row?.n ?? 0;
  },
};

export type RbacRepository = typeof rbacRepository;
