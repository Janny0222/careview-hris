import { z } from 'zod';

const requiredText = (max: number) => z.string().trim().min(1).max(max);
/** An optional profile field: omitted leaves it unchanged, null clears it. */
const clearableText = (max: number) => requiredText(max).nullable().optional();

/**
 * A TIN, accepted as typed (dashes and spaces allowed) and normalised to 9 to 12 digits. The
 * issue messages never echo the value.
 */
export const tinSchema = z
  .string()
  .max(40)
  .transform((s) => s.replace(/\D/g, ''))
  .pipe(z.string().regex(/^\d{9,12}$/, 'TIN must have 9 to 12 digits'));

/** `PUT /company`: omitted fields stay as they are, `null` clears a nullable one. */
export const updateCompanySchema = z
  .strictObject({
    legalName: requiredText(200).optional(),
    tradeName: clearableText(200),
    address: clearableText(500),
    tin: tinSchema.nullable().optional(),
    sssEmployerNo: clearableText(40),
    philhealthEmployerNo: clearableText(40),
    pagibigEmployerNo: clearableText(40),
    rdoCode: clearableText(20),
    version: z.number().int().min(1),
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateCompanyInput = z.infer<typeof updateCompanySchema>;

/** A valid IANA zone, stored in the canonical spelling the runtime reports. */
const timezoneSchema = z.string().transform((tz, ctx) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Not a valid IANA time zone' });
    return z.NEVER;
  }
});

/**
 * Compiles the `employee.numberPattern` setting into an anchored regex, or null when it is empty
 * (no check). Throws when the pattern does not compile on its own: wrapping alone is not enough,
 * because `a)|(b` compiles inside `^(?:...)$` and would escape the anchors.
 */
export function compileEmployeeNumberPattern(pattern: string): RegExp | null {
  if (pattern === '') return null;
  new RegExp(pattern, 'u');
  return new RegExp(`^(?:${pattern})$`, 'u');
}

/** An employee-number pattern: empty turns the check off; otherwise it must compile on its own. */
const employeeNumberPatternSchema = z
  .string()
  .max(200)
  .refine(
    (p) => {
      try {
        compileEmployeeNumberPattern(p);
        return true;
      } catch {
        return false;
      }
    },
    { message: 'Not a valid regular expression' },
  );

/** The settings the API allows, each with its own value schema. Unknown keys are rejected. */
export const SETTING_VALUE_SCHEMAS = {
  'app.timezone': timezoneSchema,
  'app.currency': z.literal('PHP'),
  'payslip.certifierName': z.string().max(120),
  'payslip.certifierTitle': z.string().max(120),
  'payslip.acknowledgementText': z.string().max(1000),
  'payslip.formCode': z.string().max(40),
  'employee.numberPattern': employeeNumberPatternSchema,
  'import.employeeNoPadLength': z.number().int().min(0).max(20),
} as const;
export type SettingKey = keyof typeof SETTING_VALUE_SCHEMAS;
export const SETTING_KEYS = Object.keys(SETTING_VALUE_SCHEMAS) as SettingKey[];

export const settingKeySchema = z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]);

/** `PUT /settings/:key` envelope; the value is checked against the key's schema afterwards. */
export const updateSettingSchema = z.strictObject({
  value: z.unknown(),
  version: z.number().int().min(1),
});
