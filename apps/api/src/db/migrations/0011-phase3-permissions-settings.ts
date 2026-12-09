import type { QueryInterface } from 'sequelize';

/** Hardcoded on purpose: a migration must not drift when the live PERMISSIONS constant does. */
const PERMISSIONS: readonly [key: string, description: string, sensitive: boolean][] = [
  ['org:read', 'View organization master data', false],
  ['org:manage', 'Manage organization master data', true],
  ['employee:read:directory', 'View the employee directory', false],
  ['employee:read:all', 'View all employee records', true],
  ['employee:read:sensitive', 'View sensitive employee data (pay, government IDs, bank)', true],
  ['employee:create', 'Create employees', true],
  ['employee:update', 'Update employees', true],
  ['employee:archive', 'Archive employees', true],
  ['employee:document:read', 'View employee documents', true],
  ['employee:document:manage', 'Manage employee documents', true],
  ['employee:import', 'Import employees from spreadsheets', true],
  ['self:read', 'View own employee profile', false],
];

const GRANTS: Record<string, string[]> = {
  SUPER_ADMIN: PERMISSIONS.map(([key]) => key),
  PAYROLL_OFFICER: [
    'org:read',
    'employee:read:directory',
    'employee:read:all',
    'employee:read:sensitive',
    'self:read',
  ],
  BOOKKEEPER: ['org:read', 'employee:read:directory', 'self:read'],
  EMPLOYEE: ['self:read'],
};

/** Seeded settings; the test helper `resetSettings` replays this module's `up`. */
const SETTINGS: Record<string, unknown> = {
  'employee.numberPattern': '',
  'import.employeeNoPadLength': 0,
};

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = qi.sequelize;
  for (const [key, description, sensitive] of PERMISSIONS) {
    await sql.query(
      `INSERT INTO permissions (key, description, is_sensitive) VALUES (:key, :description, :sensitive)
       ON CONFLICT DO NOTHING`,
      { replacements: { key, description, sensitive } },
    );
  }
  for (const [role, keys] of Object.entries(GRANTS)) {
    for (const key of keys) {
      await sql.query(
        `INSERT INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = :role AND p.key = :key
         ON CONFLICT DO NOTHING`,
        { replacements: { role, key } },
      );
    }
  }
  for (const [key, value] of Object.entries(SETTINGS)) {
    await sql.query(
      `INSERT INTO system_settings (key, value) VALUES (:key, CAST(:value AS jsonb))
       ON CONFLICT DO NOTHING`,
      { replacements: { key, value: JSON.stringify(value) } },
    );
  }
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = qi.sequelize;
  await sql.query('DELETE FROM system_settings WHERE key IN (:keys)', {
    replacements: { keys: Object.keys(SETTINGS) },
  });
  // role_permissions rows go with the permissions (ON DELETE CASCADE).
  await sql.query('DELETE FROM permissions WHERE key IN (:keys)', {
    replacements: { keys: PERMISSIONS.map(([key]) => key) },
  });
}
