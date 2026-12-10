export const ORG_KINDS = [
  'branches',
  'departments',
  'positions',
  'cost-centers',
  'employment-types',
] as const;
export type OrgKind = (typeof ORG_KINDS)[number];

export const EMPLOYEE_STATUSES = [
  'ACTIVE',
  'ON_LEAVE',
  'SUSPENDED',
  'RESIGNED',
  'TERMINATED',
  'RETIRED',
  'INACTIVE',
] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

export const SALARY_TYPES = ['MONTHLY', 'DAILY', 'HOURLY'] as const;
export type SalaryType = (typeof SALARY_TYPES)[number];

export const DOCUMENT_CATEGORIES = [
  'CONTRACT',
  'GOVERNMENT_FORM',
  'IDENTIFICATION',
  'CERTIFICATE',
  'PERFORMANCE',
  'OTHER',
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

export const GOV_ID_TYPES = ['sss', 'philhealth', 'pagibig', 'tin'] as const;
export type GovIdType = (typeof GOV_ID_TYPES)[number];
