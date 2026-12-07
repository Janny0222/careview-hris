import { z } from 'zod';

export const loginSchema = z.object({
  email: z.email(),
  password: z.string().min(1).max(256),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const totpSchema = z.object({
  code: z.string().regex(/^\d{6}$/),
});
export type TotpInput = z.infer<typeof totpSchema>;

export const recoveryCodeSchema = z.object({
  code: z.string().min(8).max(32),
});
export type RecoveryCodeInput = z.infer<typeof recoveryCodeSchema>;
