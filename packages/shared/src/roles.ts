export const ROLE_CODES = ['SUPER_ADMIN', 'PAYROLL_OFFICER', 'BOOKKEEPER', 'EMPLOYEE'] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

export const PRIVILEGED_ROLES: readonly RoleCode[] = [
  'SUPER_ADMIN',
  'PAYROLL_OFFICER',
  'BOOKKEEPER',
];
