export const IMPORT_MODES = ['CREATE_ONLY', 'UPDATE_ONLY', 'UPSERT'] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export const IMPORT_BATCH_STATUSES = [
  'UPLOADED',
  'PARSED',
  'MAPPED',
  'VALIDATING',
  'VALIDATED',
  'CONFIRMED',
  'PROCESSING',
  'COMPLETED',
  'FAILED',
  'CANCELLED',
] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];

export const IMPORT_ROW_STATUSES = ['VALID', 'WARNING', 'INVALID', 'DUPLICATE', 'SKIPPED'] as const;
export type ImportRowStatus = (typeof IMPORT_ROW_STATUSES)[number];

export const IMPORT_ISSUE_CODES = [
  'REQUIRED',
  'INVALID_FORMAT',
  'INVALID_DATE',
  'AMBIGUOUS_DATE',
  'INVALID_MONEY',
  'INVALID_EMAIL',
  'INVALID_MOBILE',
  'INVALID_GOV_ID',
  'AGE_OUT_OF_RANGE',
  'PATTERN_MISMATCH',
  'FORMULA_NO_VALUE',
  'UNKNOWN_REFERENCE',
  'AMBIGUOUS_REF',
  'DUPLICATE_IN_FILE',
  'DUPLICATE_GOV_ID',
  'DUPLICATE_EMAIL',
  'EXISTS',
  'NOT_FOUND',
  'SALARY_EFFECTIVE_DATE_REQUIRED',
  'SALARY_BEFORE_HIRE',
  'EFFECTIVE_DATE_CONFLICT',
  'PADDED',
  'NUMERIC_EMPLOYEE_NO',
  'SENSITIVE_SKIPPED',
] as const;
export type ImportIssueCode = (typeof IMPORT_ISSUE_CODES)[number];

export type ImportFieldKey =
  | 'employeeNo'
  | 'lastName'
  | 'firstName'
  | 'middleName'
  | 'suffix'
  | 'birthDate'
  | 'branch'
  | 'department'
  | 'position'
  | 'costCenter'
  | 'employmentType'
  | 'employmentStatus'
  | 'dateHired'
  | 'effectiveDate'
  | 'salaryType'
  | 'salaryRate'
  | 'salaryEffectiveDate'
  | 'companyEmail'
  | 'personalEmail'
  | 'mobile'
  | 'sss'
  | 'philhealth'
  | 'pagibig'
  | 'tin'
  | 'minimumWageEarner';

export interface ImportField {
  key: ImportFieldKey;
  label: string;
  aliases: string[];
  requiredOnCreate: boolean;
  group: 'core' | 'salary' | 'govIds' | 'status';
}

const f = (
  key: ImportFieldKey,
  label: string,
  group: ImportField['group'],
  requiredOnCreate: boolean,
  aliases: string[] = [],
): ImportField => ({ key, label, aliases: [label, ...aliases], requiredOnCreate, group });

export const EMPLOYEE_IMPORT_FIELDS: readonly ImportField[] = [
  f('employeeNo', 'Employee Number', 'core', true, [
    'Emp No',
    'Employee ID',
    'ID No.',
    'Employee No',
    'Emp ID',
  ]),
  f('lastName', 'Last Name', 'core', true, ['Surname', 'Family Name']),
  f('firstName', 'First Name', 'core', true, ['Given Name']),
  f('middleName', 'Middle Name', 'core', false, ['Middle Initial']),
  f('suffix', 'Suffix', 'core', false, ['Name Suffix']),
  f('birthDate', 'Birth Date', 'core', false, ['Date of Birth', 'Birthday', 'DOB']),
  f('branch', 'Branch', 'core', true, ['Branch Code', 'Site']),
  f('department', 'Department', 'core', true, ['Dept', 'Department Code']),
  f('position', 'Position', 'core', true, ['Job Title', 'Position Code']),
  f('costCenter', 'Cost Center', 'core', false, ['Cost Centre', 'Cost Center Code']),
  f('employmentType', 'Employment Type', 'core', true, ['Emp Type', 'Employment Type Code']),
  f('employmentStatus', 'Employment Status', 'status', true, ['Status', 'Emp Status']),
  f('dateHired', 'Date Hired', 'core', true, ['Hire Date', 'Date of Hire', 'Hired On']),
  f('effectiveDate', 'Effective Date', 'core', false, ['Assignment Effective Date']),
  f('salaryType', 'Salary Type', 'salary', true, ['Pay Type', 'Rate Type']),
  f('salaryRate', 'Salary Rate', 'salary', true, ['Base Rate', 'Basic Salary', 'Rate']),
  f('salaryEffectiveDate', 'Salary Effective Date', 'salary', false, ['Rate Effective Date']),
  f('companyEmail', 'Company Email', 'core', false, ['Work Email', 'Official Email']),
  f('personalEmail', 'Personal Email', 'core', false, ['Email', 'Email Address']),
  f('mobile', 'Mobile', 'core', false, ['Mobile No', 'Mobile Number', 'Cellphone', 'Contact No']),
  f('sss', 'SSS Number', 'govIds', false, ['SSS', 'SSS No']),
  f('philhealth', 'PhilHealth Number', 'govIds', false, ['PhilHealth', 'PhilHealth No']),
  f('pagibig', 'Pag-IBIG MID No.', 'govIds', false, [
    'Pag-IBIG',
    'Pagibig',
    'HDMF No',
    'Pag-IBIG Number',
  ]),
  f('tin', 'TIN', 'govIds', false, ['Tax ID', 'TIN No']),
  f('minimumWageEarner', 'Minimum Wage Earner', 'salary', false, ['MWE']),
];

/** Row counts of a validated batch; `new` and `update` count only VALID and WARNING rows. */
export interface ImportStats {
  total: number;
  valid: number;
  warning: number;
  invalid: number;
  duplicate: number;
  new: number;
  update: number;
  /** Batch totals once the commit has completed (every attempt included). */
  committed?: ImportCommitResult;
}

export const IMPORT_ROW_ACTIONS = ['CREATE', 'UPDATE', 'NONE'] as const;
export type ImportRowAction = (typeof IMPORT_ROW_ACTIONS)[number];

/** Import groups that change sensitive data; an update applies them only when ticked at confirm. */
export const IMPORT_SENSITIVE_GROUPS = ['salary', 'govIds', 'status'] as const;
export type ImportSensitiveGroup = (typeof IMPORT_SENSITIVE_GROUPS)[number];

/**
 * Rows a commit processed. `unchanged` counts existing employees with nothing written;
 * `salaryChangesApplied` counts salary rows written for update rows (a create always gets its
 * initial row).
 */
export interface ImportCommitResult {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  failed: number;
  salaryChangesApplied: number;
}
