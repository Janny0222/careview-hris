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
  it('gives EMPLOYEE only the self-service permissions', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.EMPLOYEE).toEqual(['self:read', 'self:attendance']);
  });
  it('flags the Phase 4 permissions as designed', () => {
    for (const key of [
      'schedule:read',
      'holiday:read',
      'attendance_policy:read',
      'holiday_pay_rule:read',
      'payroll_period:read',
      'self:attendance',
    ] as const) {
      expect(PERMISSIONS[key].sensitive, key).toBe(false);
    }
    for (const key of [
      'schedule:manage',
      'holiday:manage',
      'attendance_policy:manage',
      'holiday_pay_rule:manage',
      'holiday_pay_rule:activate',
      'attendance:read:all',
      'attendance:manage',
      'attendance:import',
      'attendance:correction:approve',
      'attendance:period:approve',
      'payroll_period:manage',
    ] as const) {
      expect(PERMISSIONS[key].sensitive, key).toBe(true);
    }
  });
  it('keeps HR-only Phase 4 permissions with SUPER_ADMIN', () => {
    for (const role of ['PAYROLL_OFFICER', 'BOOKKEEPER', 'EMPLOYEE'] as const) {
      for (const key of [
        'attendance:correction:approve',
        'attendance_policy:manage',
        'holiday_pay_rule:activate',
        'schedule:manage',
        'holiday:manage',
      ] as const) {
        expect(DEFAULT_ROLE_PERMISSIONS[role]).not.toContain(key);
      }
    }
    expect(DEFAULT_ROLE_PERMISSIONS.BOOKKEEPER).toContain('payroll_period:read');
    expect(DEFAULT_ROLE_PERMISSIONS.BOOKKEEPER).not.toContain('payroll_period:manage');
  });
  it('keeps BOOKKEEPER out of the full employee records', () => {
    expect(DEFAULT_ROLE_PERMISSIONS.BOOKKEEPER).not.toContain('employee:read:all');
    expect(DEFAULT_ROLE_PERMISSIONS.BOOKKEEPER).toContain('employee:read:directory');
  });
  it('privileged roles are the first three', () => {
    expect(PRIVILEGED_ROLES).toEqual(['SUPER_ADMIN', 'PAYROLL_OFFICER', 'BOOKKEEPER']);
  });
});
