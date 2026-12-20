import type { QueryInterface } from 'sequelize';

/** Hardcoded on purpose: a migration must not drift when the live PERMISSIONS constant does. */
const PERMISSIONS: readonly [key: string, description: string, sensitive: boolean][] = [
  ['schedule:read', 'View work schedules', false],
  ['schedule:manage', 'Manage work schedules and assignments', true],
  ['holiday:read', 'View the holiday calendar', false],
  ['holiday:manage', 'Manage the holiday calendar', true],
  ['attendance_policy:read', 'View attendance policies', false],
  ['attendance_policy:manage', 'Create and activate attendance policies', true],
  ['holiday_pay_rule:read', 'View holiday pay rules', false],
  ['holiday_pay_rule:manage', 'Manage holiday pay rules', true],
  ['holiday_pay_rule:activate', 'Activate holiday pay rules', true],
  ['attendance:read:all', 'View all attendance records', true],
  ['attendance:manage', 'Enter, void and resolve attendance; process ranges', true],
  ['attendance:import', 'Import attendance logs from DTR files', true],
  ['attendance:correction:approve', 'Approve or reject attendance corrections', true],
  ['attendance:period:approve', 'Approve or reopen period attendance', true],
  ['payroll_period:read', 'View payroll periods', false],
  ['payroll_period:manage', 'Manage payroll periods', true],
  ['self:attendance', 'View own schedule, attendance and holidays; request corrections', false],
];

const GRANTS: Record<string, string[]> = {
  SUPER_ADMIN: PERMISSIONS.map(([key]) => key),
  PAYROLL_OFFICER: [
    'schedule:read',
    'holiday:read',
    'attendance_policy:read',
    'holiday_pay_rule:read',
    'attendance:read:all',
    'attendance:manage',
    'attendance:import',
    'attendance:period:approve',
    'payroll_period:read',
    'payroll_period:manage',
    'self:attendance',
  ],
  BOOKKEEPER: ['payroll_period:read', 'self:attendance'],
  EMPLOYEE: ['self:attendance'],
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
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  // role_permissions rows go with the permissions (ON DELETE CASCADE).
  await qi.sequelize.query('DELETE FROM permissions WHERE key IN (:keys)', {
    replacements: { keys: PERMISSIONS.map(([key]) => key) },
  });
}
