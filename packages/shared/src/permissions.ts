import type { RoleCode } from './roles.ts';

export const PERMISSIONS = {
  'user:read': { description: 'View users', sensitive: false },
  'user:create': { description: 'Create users', sensitive: true },
  'user:update': { description: 'Update users', sensitive: true },
  'user:disable': { description: 'Disable or enable users', sensitive: true },
  'role:read': { description: 'View roles and permissions', sensitive: false },
  'role:assign': { description: 'Assign roles to users', sensitive: true },
  'session:revoke_any': { description: "Revoke any user's sessions", sensitive: true },
  'audit:read': { description: 'View the audit log', sensitive: true },
  'company:read': { description: 'View company profile', sensitive: false },
  'company:update': { description: 'Update company profile', sensitive: true },
  'settings:read': { description: 'View system settings', sensitive: false },
  'settings:update': { description: 'Update system settings', sensitive: true },
  'job:read': { description: 'View background job status', sensitive: false },
  'org:read': { description: 'View organization master data', sensitive: false },
  'org:manage': { description: 'Manage organization master data', sensitive: true },
  'employee:read:directory': { description: 'View the employee directory', sensitive: false },
  'employee:read:all': { description: 'View all employee records', sensitive: true },
  'employee:read:sensitive': {
    description: 'View sensitive employee data (pay, government IDs, bank)',
    sensitive: true,
  },
  'employee:create': { description: 'Create employees', sensitive: true },
  'employee:update': { description: 'Update employees', sensitive: true },
  'employee:archive': { description: 'Archive employees', sensitive: true },
  'employee:document:read': { description: 'View employee documents', sensitive: true },
  'employee:document:manage': { description: 'Manage employee documents', sensitive: true },
  'employee:import': { description: 'Import employees from spreadsheets', sensitive: true },
  'self:read': { description: 'View own employee profile', sensitive: false },
  'schedule:read': { description: 'View work schedules', sensitive: false },
  'schedule:manage': { description: 'Manage work schedules and assignments', sensitive: true },
  'holiday:read': { description: 'View the holiday calendar', sensitive: false },
  'holiday:manage': { description: 'Manage the holiday calendar', sensitive: true },
  'attendance_policy:read': { description: 'View attendance policies', sensitive: false },
  'attendance_policy:manage': {
    description: 'Create and activate attendance policies',
    sensitive: true,
  },
  'holiday_pay_rule:read': { description: 'View holiday pay rules', sensitive: false },
  'holiday_pay_rule:manage': { description: 'Manage holiday pay rules', sensitive: true },
  'holiday_pay_rule:activate': { description: 'Activate holiday pay rules', sensitive: true },
  'attendance:read:all': { description: 'View all attendance records', sensitive: true },
  'attendance:manage': {
    description: 'Enter, void and resolve attendance; process ranges',
    sensitive: true,
  },
  'attendance:import': { description: 'Import attendance logs from DTR files', sensitive: true },
  'attendance:correction:approve': {
    description: 'Approve or reject attendance corrections',
    sensitive: true,
  },
  'attendance:period:approve': {
    description: 'Approve or reopen period attendance',
    sensitive: true,
  },
  'payroll_period:read': { description: 'View payroll periods', sensitive: false },
  'payroll_period:manage': { description: 'Manage payroll periods', sensitive: true },
  'self:attendance': {
    description: 'View own schedule, attendance and holidays; request corrections',
    sensitive: false,
  },
} as const satisfies Record<string, { description: string; sensitive: boolean }>;

export type PermissionKey = keyof typeof PERMISSIONS;

const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionKey[];
const READ_ONLY_STAFF: PermissionKey[] = ['company:read', 'settings:read', 'job:read'];

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, PermissionKey[]> = {
  SUPER_ADMIN: ALL_PERMISSIONS,
  PAYROLL_OFFICER: [
    ...READ_ONLY_STAFF,
    'org:read',
    'employee:read:directory',
    'employee:read:all',
    'employee:read:sensitive',
    'self:read',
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
  BOOKKEEPER: [
    ...READ_ONLY_STAFF,
    'org:read',
    'employee:read:directory',
    'self:read',
    'payroll_period:read',
    'self:attendance',
  ],
  EMPLOYEE: ['self:read', 'self:attendance'],
};
