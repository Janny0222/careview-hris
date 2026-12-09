import type { RoleCode } from '@careview/shared';

export const ROLE_LABELS: Record<RoleCode, string> = {
  SUPER_ADMIN: 'HR / Super Admin',
  PAYROLL_OFFICER: 'Payroll officer',
  BOOKKEEPER: 'Bookkeeper',
  EMPLOYEE: 'Employee',
};

/** Two-letter initials from an email's local part, for avatars. */
export function initialsOf(email: string): string {
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? `${parts[0]?.[0]}${parts[1]?.[0]}` : local.slice(0, 2);
  return letters.toUpperCase() || '?';
}
