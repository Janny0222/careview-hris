import { describe, expect, it } from 'vitest';
import { makeMe } from '@/test/fixtures';
import { buildNav, landingPath } from './nav';

describe('buildNav', () => {
  it('gives an employee-only user just the dashboard', () => {
    const items = buildNav(makeMe(['EMPLOYEE']));
    expect(items.map((i) => i.label)).toEqual(['Dashboard']);
    expect(items[0]?.to).toBe('/me');
  });

  it('gives a super admin all five items', () => {
    const items = buildNav(makeMe(['SUPER_ADMIN']));
    expect(items.map((i) => i.label)).toEqual([
      'Dashboard',
      'Users',
      'Roles',
      'Company & Settings',
      'Audit log',
    ]);
  });

  it('filters by permission, not by role', () => {
    const me = makeMe(['PAYROLL_OFFICER'], { permissions: ['company:read', 'audit:read'] });
    expect(buildNav(me).map((i) => i.label)).toEqual(['Dashboard', 'Company & Settings', 'Audit log']);
  });

  it('points the dashboard item at the role landing page', () => {
    expect(buildNav(makeMe(['BOOKKEEPER']))[0]?.to).toBe('/bookkeeping');
  });
});

describe('landingPath', () => {
  it('picks the highest role first', () => {
    expect(landingPath(makeMe(['EMPLOYEE', 'SUPER_ADMIN']))).toBe('/hr');
    expect(landingPath(makeMe(['BOOKKEEPER', 'PAYROLL_OFFICER']))).toBe('/payroll');
    expect(landingPath(makeMe(['EMPLOYEE', 'BOOKKEEPER']))).toBe('/bookkeeping');
    expect(landingPath(makeMe(['EMPLOYEE']))).toBe('/me');
  });

  it('falls back to /me for a user with no roles', () => {
    expect(landingPath(makeMe([]))).toBe('/me');
  });
});
