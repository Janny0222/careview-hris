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
  ],
  BOOKKEEPER: [...READ_ONLY_STAFF, 'org:read', 'employee:read:directory', 'self:read'],
  EMPLOYEE: ['self:read'],
};
