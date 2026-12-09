import type { PermissionKey } from './permissions.ts';
import type { RoleCode } from './roles.ts';

/** The signed-in user as returned by `GET /auth/me` and a completed login. */
export interface MeDto {
  id: string;
  email: string;
  roles: RoleCode[];
  permissions: PermissionKey[];
  mfaEnabled: boolean;
  /** True when the user holds a role that requires MFA and has not enrolled yet. */
  mustEnrollMfa: boolean;
}
