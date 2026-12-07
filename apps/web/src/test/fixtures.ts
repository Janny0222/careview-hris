import { DEFAULT_ROLE_PERMISSIONS, type MeDto, type RoleCode } from '@careview/shared';

/** A signed-in user holding `roles`, with exactly the default permissions of those roles. */
export function makeMe(roles: RoleCode[], overrides: Partial<MeDto> = {}): MeDto {
  const permissions = [...new Set(roles.flatMap((r) => DEFAULT_ROLE_PERMISSIONS[r]))];
  return {
    id: '0190a0b0-0000-7000-8000-000000000001',
    email: 'someone@example.test',
    roles,
    permissions,
    mfaEnabled: roles.some((r) => r !== 'EMPLOYEE'),
    mustEnrollMfa: false,
    ...overrides,
  };
}
