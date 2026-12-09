import { describe, expect, it } from 'vitest';
import { DEFAULT_ROLE_PERMISSIONS, PERMISSIONS } from './permissions.ts';
import { PRIVILEGED_ROLES, ROLE_CODES } from './roles.ts';

describe('default role permissions', () => {
  it('only references defined permission keys', () => {
    for (const role of ROLE_CODES) {
      for (const key of DEFAULT_ROLE_PERMISSIONS[role]) {
        expect(PERMISSIONS).toHaveProperty(key);
      }
    }
  });
  it('gives SUPER_ADMIN every permission', () => {
    expect([...DEFAULT_ROLE_PERMISSIONS.SUPER_ADMIN].sort()).toEqual(
      Object.keys(PERMISSIONS).sort(),
    );
  });
  it('gives EMPLOYEE only self:read', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.EMPLOYEE).toEqual(['self:read']);
  });
  it('keeps BOOKKEEPER out of the full employee records', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.BOOKKEEPER).not.toContain('employee:read:all');
    expect(DEFAULT_ROLE_PERMISSIONS.BOOKKEEPER).toContain('employee:read:directory');
  });
  it('privileged roles are the first three', () => {
    expect(PRIVILEGED_ROLES).toEqual(['SUPER_ADMIN', 'PAYROLL_OFFICER', 'BOOKKEEPER']);
  });
});
