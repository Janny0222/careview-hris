import { z } from 'zod';
import { uuidSchema } from './common.ts';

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
  recoveryCode: z.string().min(8).max(32),
});
export type RecoveryCodeInput = z.infer<typeof recoveryCodeSchema>;

/** `POST /auth/mfa/verify-login`: a TOTP code or a recovery code. */
export const mfaVerifyLoginSchema = z.union([totpSchema, recoveryCodeSchema]);
export type MfaVerifyLoginInput = z.infer<typeof mfaVerifyLoginSchema>;

/** `POST /auth/mfa/disable`: an admin resetting another user's MFA. */
export const mfaDisableSchema = z.object({
  userId: uuidSchema,
  reason: z.string().trim().min(1).max(500),
});
export type MfaDisableInput = z.infer<typeof mfaDisableSchema>;

/** `POST /auth/login`: deliberately loose (no email format check) so failures stay generic. */
export const loginRequestSchema = z.object({
  email: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024),
});
