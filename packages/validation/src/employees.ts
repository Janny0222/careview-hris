import { EMPLOYEE_STATUSES, SALARY_TYPES } from '@careview/shared';
import { z } from 'zod';
import { uuidSchema } from './common.ts';
import { tinSchema } from './settings.ts';

/** Employee numbers are trimmed and uppercased; leading zeros are always kept. */
export function normalizeEmployeeNo(s: string): string {
  return s.trim().toUpperCase();
}

export const employeeNoSchema = z
  .string()
  .max(100)
  .transform(normalizeEmployeeNo)
  .pipe(z.string().min(1).max(40));

/** An ISO calendar date (`YYYY-MM-DD`) that exists. */
export const isoDateSchema = z.iso.date();

/** `numeric(14,2)` as a string: up to 12 integer digits and 2 decimals. Never a JS number. */
export const moneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,12}(\.\d{1,2})?$/, 'Must be an amount with up to 2 decimals')
  .refine((s) => /[1-9]/.test(s), 'Must be greater than zero');

const requiredText = (max: number) => z.string().trim().min(1).max(max);
/** Optional profile text: omitted leaves it unchanged, null clears it. */
const clearableText = (max: number) => requiredText(max).nullable().optional();
const email = z.string().trim().toLowerCase().max(320).pipe(z.email());
const reason = z.string().trim().min(10).max(500);

/** Digits only, exactly `len` of them; messages never echo the value. */
const digitsSchema = (label: string, min: number, max = min) =>
  z
    .string()
    .max(40)
    .transform((s) => s.replace(/\D/g, ''))
    .pipe(
      z
        .string()
        .regex(
          new RegExp(`^\\d{${min},${max}}$`),
          min === max
            ? `${label} must have ${min} digits`
            : `${label} must have ${min} to ${max} digits`,
        ),
    );

/** Government IDs, normalized to digits. Omitted leaves a value as is; null clears it. */
export const govIdsSchema = z.strictObject({
  sss: digitsSchema('SSS number', 10).nullable().optional(),
  philhealth: digitsSchema('PhilHealth number', 12).nullable().optional(),
  pagibig: digitsSchema('Pag-IBIG number', 12).nullable().optional(),
  tin: tinSchema.nullable().optional(),
});
export type GovIdsInput = z.infer<typeof govIdsSchema>;

/** `PUT /employees/:id/gov-ids`: the IDs to change plus the reason for the audit log. */
export const setGovIdsSchema = govIdsSchema
  .extend({ reason })
  .refine((v) => Object.keys(v).some((k) => k !== 'reason'), { message: 'Nothing to update' });
export type SetGovIdsInput = z.infer<typeof setGovIdsSchema>;

/** `PUT /employees/:id/bank-account`: the primary payroll account from `validFrom` (default today). */
export const bankAccountSchema = z.strictObject({
  bankName: requiredText(120),
  accountName: requiredText(200),
  accountNo: digitsSchema('Account number', 6, 20),
  validFrom: isoDateSchema.optional(),
  reason,
});
export type BankAccountInput = z.infer<typeof bankAccountSchema>;

const personalShape = {
  lastName: requiredText(100),
  firstName: requiredText(100),
  middleName: clearableText(100),
  suffix: clearableText(100),
  birthDate: isoDateSchema.nullable().optional(),
  personalEmail: email.nullable().optional(),
  companyEmail: email.nullable().optional(),
  mobile: clearableText(40),
  address: clearableText(500),
  emergencyContactName: clearableText(200),
  emergencyContactRelationship: clearableText(100),
  emergencyContactPhone: clearableText(40),
};

const employmentShape = {
  branchId: uuidSchema,
  departmentId: uuidSchema,
  positionId: uuidSchema,
  costCenterId: uuidSchema.nullable().optional(),
  employmentTypeId: uuidSchema,
};

const salaryShape = {
  salaryType: z.enum(SALARY_TYPES),
  baseRate: moneySchema,
  isMinimumWageEarner: z.boolean().default(false),
};

/** `POST /employees`: the 201 record with its starting assignment, status and salary. */
export const createEmployeeSchema = z.strictObject({
  employeeNo: employeeNoSchema,
  ...personalShape,
  dateHired: isoDateSchema,
  employment: z.strictObject(employmentShape),
  status: z.enum(EMPLOYEE_STATUSES),
  salary: z.strictObject(salaryShape),
  govIds: govIdsSchema.optional(),
});
export type CreateEmployeeInput = z.infer<typeof createEmployeeSchema>;

/** `PATCH /employees/:id`: personal fields only; `version` guards stale edits. */
export const updateEmployeeSchema = z
  .strictObject({ ...z.object(personalShape).partial().shape, version: z.number().int().min(1) })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

/** `POST /employees/:id/archive` */
export const archiveEmployeeSchema = z.strictObject({
  reason,
  version: z.number().int().min(1),
});
export type ArchiveEmployeeInput = z.infer<typeof archiveEmployeeSchema>;

const effective = { validFrom: isoDateSchema, reason };

/** `POST /employees/:id/employment`: a transfer or reassignment from `validFrom`. */
export const employmentChangeSchema = z.strictObject({ ...employmentShape, ...effective });
export type EmploymentChangeInput = z.infer<typeof employmentChangeSchema>;

/** `POST /employees/:id/status` */
export const statusChangeSchema = z.strictObject({
  status: z.enum(EMPLOYEE_STATUSES),
  ...effective,
});
export type StatusChangeInput = z.infer<typeof statusChangeSchema>;

/** `POST /employees/:id/salary` */
export const salaryChangeSchema = z.strictObject({
  ...salaryShape,
  // Omitted: keeps the flag of the latest salary row (no silent reset to false).
  isMinimumWageEarner: z.boolean().optional(),
  ...effective,
});
export type SalaryChangeInput = z.infer<typeof salaryChangeSchema>;

export const REVEALABLE_FIELDS = ['sss', 'philhealth', 'pagibig', 'tin', 'bankAccountNo'] as const;
export type RevealableField = (typeof REVEALABLE_FIELDS)[number];

/** `POST /employees/:id/reveal`: shows one full value; the reason is audited, the value never. */
export const revealSchema = z.strictObject({ field: z.enum(REVEALABLE_FIELDS), reason });
export type RevealInput = z.infer<typeof revealSchema>;

const boolString = z.enum(['true', 'false']).transform((s) => s === 'true');

/** `GET /employees` query string. */
export const listEmployeesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().min(1).max(100).optional(),
  employeeNo: employeeNoSchema.optional(),
  branchId: uuidSchema.optional(),
  departmentId: uuidSchema.optional(),
  employmentTypeId: uuidSchema.optional(),
  status: z.enum(EMPLOYEE_STATUSES).optional(),
  includeArchived: boolString.optional(),
  sort: z.enum(['employeeNo', 'lastName', 'dateHired']).default('employeeNo'),
});
export type ListEmployeesQuery = z.infer<typeof listEmployeesQuerySchema>;
