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
} as const satisfies Record<string, { description: string; sensitive: boolean }>;

export type PermissionKey = keyof typeof PERMISSIONS;

const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionKey[];
const READ_ONLY_STAFF: PermissionKey[] = ['company:read', 'settings:read', 'job:read'];

export const DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, PermissionKey[]> = {
  SUPER_ADMIN: ALL_PERMISSIONS,
  PAYROLL_OFFICER: [...READ_ONLY_STAFF],
  BOOKKEEPER: [...READ_ONLY_STAFF],
  EMPLOYEE: [],
};
