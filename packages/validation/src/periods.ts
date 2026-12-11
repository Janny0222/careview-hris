import { PAYROLL_FREQUENCIES, PERIOD_ATTENDANCE_STATUSES } from '@careview/shared';
import { z } from 'zod';
import { isoDateSchema } from './employees.ts';

const code = z.string().trim().min(1).max(40);
const version = z.number().int().min(1);

export const createPeriodSchema = z.strictObject({
  code,
  frequency: z.enum(PAYROLL_FREQUENCIES),
  startDate: isoDateSchema,
  endDate: isoDateSchema,
  payDate: isoDateSchema.nullable().optional(),
});
export type CreatePeriodInput = z.infer<typeof createPeriodSchema>;

export const updatePeriodSchema = z
  .strictObject({
    code: code.optional(),
    frequency: z.enum(PAYROLL_FREQUENCIES).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
    payDate: isoDateSchema.nullable().optional(),
    version,
  })
  .refine((v) => Object.keys(v).some((k) => k !== 'version'), { message: 'Nothing to update' });
export type UpdatePeriodInput = z.infer<typeof updatePeriodSchema>;

export const listPeriodsQuerySchema = z.strictObject({
  from: isoDateSchema.optional(),
  to: isoDateSchema.optional(),
  status: z.enum(PERIOD_ATTENDANCE_STATUSES).optional(),
});
export type ListPeriodsQuery = z.infer<typeof listPeriodsQuerySchema>;
