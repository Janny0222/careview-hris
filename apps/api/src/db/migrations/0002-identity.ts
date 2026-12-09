import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS, ROLE_CODES, type RoleCode } from '@careview/shared';
import type { QueryInterface } from 'sequelize';

const ROLE_NAMES: Record<RoleCode, string> = {
  SUPER_ADMIN: 'HR / Super Admin',
  PAYROLL_OFFICER: 'Payroll Officer',
  BOOKKEEPER: 'Bookkeeper',
  EMPLOYEE: 'Employee',
};

const AUDIT_COLS = `
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string, bind?: unknown[]) =>
    qi.sequelize.query(s, bind ? { bind: bind as (string | boolean)[] } : undefined);

  await sql(`CREATE TABLE users (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    email citext NOT NULL UNIQUE,
    password_hash text NOT NULL,
    status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
    mfa_secret_enc bytea NULL,
    mfa_enabled boolean NOT NULL DEFAULT false,
    failed_attempts integer NOT NULL DEFAULT 0,
    locked_until timestamptz NULL,
    last_login_at timestamptz NULL,
    employee_id uuid NULL UNIQUE,
    version integer NOT NULL DEFAULT 1,${AUDIT_COLS}
  )`);

  await sql(`CREATE TABLE roles (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    code text NOT NULL UNIQUE,
    name text NOT NULL,
    is_system boolean NOT NULL DEFAULT false,${AUDIT_COLS}
  )`);

  await sql(`CREATE TABLE permissions (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    key text NOT NULL UNIQUE,
    description text NOT NULL,
    is_sensitive boolean NOT NULL DEFAULT false,${AUDIT_COLS}
  )`);

  await sql(`CREATE TABLE role_permissions (
    role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    permission_id uuid NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
    granted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (role_id, permission_id)
  )`);

  await sql(`CREATE TABLE user_roles (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role_id uuid NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
    granted_by uuid NULL,
    granted_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, role_id)
  )`);

  await sql(`CREATE TABLE sessions (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    refresh_token_hash text NOT NULL UNIQUE,
    previous_token_hash text NULL,
    rotated_at timestamptz NULL,
    family_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    last_used_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz NULL,
    revoke_reason text NULL,
    ip text NULL,
    user_agent text NULL,${AUDIT_COLS}
  )`);
  await sql('CREATE INDEX sessions_user_id_idx ON sessions (user_id)');
  await sql('CREATE INDEX sessions_family_id_idx ON sessions (family_id)');
  await sql(
    'CREATE INDEX sessions_previous_token_hash_idx ON sessions (previous_token_hash) WHERE previous_token_hash IS NOT NULL',
  );

  await sql(`CREATE TABLE mfa_recovery_codes (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash text NOT NULL,
    used_at timestamptz NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await sql('CREATE INDEX mfa_recovery_codes_user_id_idx ON mfa_recovery_codes (user_id)');

  // Seed from the shared constants (never from copied literals).
  for (const code of ROLE_CODES) {
    await sql('INSERT INTO roles (code, name, is_system) VALUES ($1, $2, true)', [
      code,
      ROLE_NAMES[code],
    ]);
  }
  for (const [key, meta] of Object.entries(PERMISSIONS)) {
    await sql('INSERT INTO permissions (key, description, is_sensitive) VALUES ($1, $2, $3)', [
      key,
      meta.description,
      meta.sensitive,
    ]);
  }
  for (const code of ROLE_CODES) {
    for (const key of DEFAULT_ROLE_PERMISSIONS[code]) {
      await sql(
        `INSERT INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = $1 AND p.key = $2`,
        [code, key],
      );
    }
  }
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP TABLE IF EXISTS mfa_recovery_codes');
  await sql('DROP TABLE IF EXISTS sessions');
  await sql('DROP TABLE IF EXISTS user_roles');
  await sql('DROP TABLE IF EXISTS role_permissions');
  await sql('DROP TABLE IF EXISTS permissions');
  await sql('DROP TABLE IF EXISTS roles');
  await sql('DROP TABLE IF EXISTS users');
}
