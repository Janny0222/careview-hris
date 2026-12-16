import { HOLIDAY_TYPES } from '@careview/shared';
import { z } from 'zod';
import { isoDateSchema } from './employees.ts';

const rowVersion = z.number().int().min(1);
const text = (max: number) => z.string().trim().min(1).max(max);
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm (24-hour)');
const int = (min: number, max: number) => z.number().int().min(min).max(max);

const NEEDS_SOURCE = new Set(['REGULAR', 'SPECIAL_NON_WORKING', 'SPECIAL_WORKING']);

// ---- holidays ---------------------------------------------------------------------------------

/** LOCAL needs a branch and only LOCAL has one; REGULAR and SPECIAL_* need a source reference. */
export function holidayShapeIssues(v: {
  holidayType: string;
  branchId?: string | null | undefined;
  sourceReference?: string | null | undefined;
}): { path: 'branchId' | 'sourceReference'; message: string }[] {
  const issues: { path: 'branchId' | 'sourceReference'; message: string }[] = [];
  const local = v.holidayType === 'LOCAL';
  if (local !== (v.branchId != null)) {
    issues.push({
      path: 'branchId',
      message: local ? 'A local holiday needs a branch' : 'Only a local holiday has a branch',
    });
  }
  if (NEEDS_SOURCE.has(v.holidayType) && !v.sourceReference?.trim()) {
    issues.push({
      path: 'sourceReference',
      message: 'Regular and special holidays need the proclamation reference',
    });
  }
  return issues;
}

function holidayIssues(v: Parameters<typeof holidayShapeIssues>[0], ctx: z.RefinementCtx) {
  for (const i of holidayShapeIssues(v)) {
    ctx.addIssue({ code: 'custom', path: [i.path], message: i.message });
  }
}

export const createHolidaySchema = z
  .strictObject({
    date: isoDateSchema,
    name: text(200),
    holidayType: z.enum(HOLIDAY_TYPES),
    branchId: z.uuid().nullable().optional(),
    sourceReference: text(500).nullable().optional(),
  })
  .superRefine(holidayIssues);
export type CreateHolidayInput = z.infer<typeof createHolidaySchema>;

/** A holiday keeps its type; to change it, delete and re-create. */
export const updateHolidaySchema = z
  .strictObject({
    date: isoDateSchema.optional(),
    name: text(200).optional(),
    branchId: z.uuid().nullable().optional(),
    sourceReference: text(500).nullable().optional(),
    version: rowVersion,
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdateHolidayInput = z.infer<typeof updateHolidaySchema>;

export const listHolidaysQuerySchema = z
  .strictObject({
    year: z.coerce.number().int().min(2000).max(2100).optional(),
    from: isoDateSchema.optional(),
    to: isoDateSchema.optional(),
    branchId: z.uuid().optional(),
    holidayType: z.enum(HOLIDAY_TYPES).optional(),
  })
  .refine((v) => v.year === undefined || (v.from === undefined && v.to === undefined), {
    message: 'Use year or from/to, not both',
  });
export type ListHolidaysQuery = z.infer<typeof listHolidaysQuerySchema>;

export const ownHolidaysQuerySchema = z.strictObject({
  year: z.coerce.number().int().min(2000).max(2100),
});
export type OwnHolidaysQuery = z.infer<typeof ownHolidaysQuerySchema>;

// ---- attendance policies ----------------------------------------------------------------------

export const roundingSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('EXACT') }),
  z.strictObject({
    mode: z.literal('BLOCK'),
    minutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(30)]),
    direction: z.enum(['UP', 'DOWN']),
  }),
]);

const policyShape = {
  label: text(200),
  validFrom: isoDateSchema,
  validTo: isoDateSchema.nullable().optional(),
  graceMinutes: int(0, 120),
  lateMode: z.enum(['FROM_START', 'BEYOND_GRACE']),
  lateRounding: roundingSchema,
  undertimeRounding: roundingSchema,
  duplicateScanSeconds: int(0, 600),
  minOtMinutes: int(0, 240),
  attributionToleranceMinutes: int(30, 480),
  otTailMinutes: int(0, 960),
  ndStart: timeSchema,
  ndEnd: timeSchema,
  normalDayMinutes: int(60, 720),
};

const rangeOk = (v: { validFrom?: string | undefined; validTo?: string | null | undefined }) =>
  v.validFrom === undefined || v.validTo == null || v.validTo >= v.validFrom;
const rangeMessage = { message: 'validTo must not be before validFrom', path: ['validTo'] };

const ndOk = (v: { ndStart?: string | undefined; ndEnd?: string | undefined }) =>
  v.ndStart === undefined || v.ndEnd === undefined || v.ndStart !== v.ndEnd;
const ndMessage = { message: 'ndStart and ndEnd must differ', path: ['ndEnd'] };

export const createPolicySchema = z
  .strictObject(policyShape)
  .refine(rangeOk, rangeMessage)
  .refine(ndOk, ndMessage);
export type CreatePolicyInput = z.infer<typeof createPolicySchema>;

/** Only a version that is not yet active can be edited. */
export const updatePolicySchema = z
  .strictObject(policyShape)
  .partial()
  .extend({ rowVersion })
  .refine((v) => Object.keys(v).some((k) => k !== 'rowVersion'), { message: 'Nothing to update' })
  .refine(rangeOk, rangeMessage)
  .refine(ndOk, ndMessage);
export type UpdatePolicyInput = z.infer<typeof updatePolicySchema>;

export const activatePolicySchema = z.strictObject({ rowVersion: rowVersion.optional() });
export type ActivatePolicyInput = z.infer<typeof activatePolicySchema>;

// ---- holiday pay rules ------------------------------------------------------------------------

export const HOLIDAY_PAY_DAY_TYPES = [
  'ORDINARY',
  'REST_DAY',
  'SPECIAL_NON_WORKING',
  'SPECIAL_NON_WORKING_REST_DAY',
  'REGULAR',
  'REGULAR_REST_DAY',
  'DOUBLE_REGULAR',
  'DOUBLE_REGULAR_REST_DAY',
  'SPECIAL_WORKING',
] as const;

/** A multiplier as a decimal string, e.g. `"1.30"` (never a JS number). */
const multiplier = z.string().regex(/^\d{1,2}(\.\d{1,4})?$/, 'Use a decimal string like "1.30"');

const dayRuleSchema = z.strictObject({
  worked: multiplier,
  notWorked: multiplier.nullable(),
  ot: multiplier,
  ndPremium: multiplier,
});

export const holidayPayRulesSchema = z.strictObject(
  Object.fromEntries(HOLIDAY_PAY_DAY_TYPES.map((k) => [k, dayRuleSchema])) as Record<
    (typeof HOLIDAY_PAY_DAY_TYPES)[number],
    typeof dayRuleSchema
  >,
);
export type HolidayPayRules = z.infer<typeof holidayPayRulesSchema>;

export const createPayRuleSchema = z
  .strictObject({
    validFrom: isoDateSchema,
    validTo: isoDateSchema.nullable().optional(),
    rules: holidayPayRulesSchema,
    sourceReference: text(500),
  })
  .refine(rangeOk, rangeMessage);
export type CreatePayRuleInput = z.infer<typeof createPayRuleSchema>;

export const updatePayRuleSchema = z
  .strictObject({
    validFrom: isoDateSchema.optional(),
    validTo: isoDateSchema.nullable().optional(),
    rules: holidayPayRulesSchema.optional(),
    sourceReference: text(500).optional(),
    rowVersion: rowVersion,
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'rowVersion'), { message: 'Nothing to update' })
  .refine(rangeOk, rangeMessage);
export type UpdatePayRuleInput = z.infer<typeof updatePayRuleSchema>;

/** The checker confirms the source they validated the multipliers against. */
export const activatePayRuleSchema = z.strictObject({
  /** The issuance the checker validated against: new text, never the NOT VALIDATED marker. */
  sourceReference: text(500)
    .min(10)
    .refine((v) => !/not validated/i.test(v), {
      message: 'The source reference must not say NOT VALIDATED',
    }),
  verifiedAgainstSource: z.literal(true),
  rowVersion: rowVersion.optional(),
});
export type ActivatePayRuleInput = z.infer<typeof activatePayRuleSchema>;

export const retirePayRuleSchema = z.strictObject({
  reason: text(500).optional(),
  rowVersion: rowVersion.optional(),
});
export type RetirePayRuleInput = z.infer<typeof retirePayRuleSchema>;

export const listPayRulesQuerySchema = z.strictObject({
  status: z.enum(['DRAFT', 'ACTIVE', 'RETIRED']).optional(),
});
export type ListPayRulesQuery = z.infer<typeof listPayRulesQuerySchema>;
