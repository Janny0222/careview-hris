import { ROLE_CODES } from '@careview/shared';
import { z } from 'zod';
import { uuidSchema } from './common.ts';

/** A required, human-written justification recorded in the audit log. */
export const reasonSchema = z.string().trim().min(1).max(500);

/** New account passwords (activation). */
export const passwordSchema = z.string().min(12).max(128);

/** Lowercased and trimmed before the format check, so `A@X.com ` and `a@x.com` are one email. */
export const userEmailSchema = z.string().trim().toLowerCase().max(320).pipe(z.email());

export const roleCodesSchema = z
  .array(z.enum(ROLE_CODES))
  .min(1)
  .max(ROLE_CODES.length)
  .refine((roles) => new Set(roles).size === roles.length, { message: 'Roles must be unique' });

/** `POST /users` */
export const createUserSchema = z.strictObject({
  email: userEmailSchema,
  roles: roleCodesSchema,
  employeeId: uuidSchema.nullable().optional(),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;

/** `PATCH /users/:id`: only email and employeeId are editable; `version` guards stale edits. */
export const updateUserSchema = z
  .strictObject({
    email: userEmailSchema.optional(),
    employeeId: uuidSchema.nullable().optional(),
    version: z.number().int().min(1),
  })
  .refine((v) => v.email !== undefined || v.employeeId !== undefined, {
    message: 'Nothing to update',
  });
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

/** `POST /users/:id/disable` and `POST /users/:id/enable` */
export const userStatusChangeSchema = z.strictObject({ reason: reasonSchema });
export type UserStatusChangeInput = z.infer<typeof userStatusChangeSchema>;

/** `PUT /users/:id/roles`: replaces the user's roles. */
export const assignRolesSchema = z.strictObject({ roles: roleCodesSchema, reason: reasonSchema });
export type AssignRolesInput = z.infer<typeof assignRolesSchema>;

/** `GET /users` query string. */
export const listUsersQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().min(1).max(320).optional(),
  status: z.enum(['ACTIVE', 'DISABLED']).optional(),
});
export type ListUsersQuery = z.infer<typeof listUsersQuerySchema>;

/** `POST /auth/activate` (public). */
export const activateSchema = z.strictObject({
  token: z.string().min(1).max(256),
  password: passwordSchema,
});
export type ActivateInput = z.infer<typeof activateSchema>;
