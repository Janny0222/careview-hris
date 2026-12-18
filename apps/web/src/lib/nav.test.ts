import { describe, expect, it } from 'vitest';
import { makeMe } from '@/test/fixtures';
import { breadcrumbsFor, buildNav, landingPath } from './nav';

describe('buildNav', () => {
  it('gives an employee-only user just the dashboard', () => {
    const items = buildNav(makeMe(['EMPLOYEE']));
    expect(items.map((i) => i.label)).toEqual(['Dashboard']);
    expect(items[0]?.to).toBe('/me');
  });

  it('gives a super admin every item, grouped', () => {
    const items = buildNav(makeMe(['SUPER_ADMIN']));
    expect(items.map((i) => i.label)).toEqual([
      'Dashboard',
      'Employees',
      'Import employees',
      'Import DTR',
      'Attendance records',
      'Discrepancies',
      'Correction requests',
      'Unmatched logs',
      'Schedules',
      'Holidays',
      'Payroll periods',
      'Users',
      'Roles',
      'Company & Settings',
      'Organization',
      'Attendance policies',
      'Holiday pay rules',
      'Audit log',
    ]);
    const groupOf = (label: string) => items.find((i) => i.label === label)?.group;
    expect(groupOf('Schedules')).toBe('Attendance');
    expect(groupOf('Import DTR')).toBe('Attendance');
    expect(groupOf('Discrepancies')).toBe('Attendance');
    expect(groupOf('Payroll periods')).toBe('Attendance');
    expect(groupOf('Holiday pay rules')).toBe('Administration');
  });

  it('gives a payroll officer the directory, attendance setup and read-only settings', () => {
    const items = buildNav(makeMe(['PAYROLL_OFFICER']));
    expect(items.map((i) => i.label)).toEqual([
      'Dashboard',
      'Employees',
      'Import DTR',
      'Attendance records',
      'Discrepancies',
      'Unmatched logs',
      'Schedules',
      'Holidays',
      'Payroll periods',
      'Company & Settings',
      'Organization',
      'Attendance policies',
      'Holiday pay rules',
    ]);
    expect(items.find((i) => i.label === 'Organization')?.to).toBe('/hr/org/branches');
  });

  it('filters by permission, not by role', () => {
    const me = makeMe(['PAYROLL_OFFICER'], { permissions: ['company:read', 'audit:read'] });
    expect(buildNav(me).map((i) => i.label)).toEqual([
      'Dashboard',
      'Company & Settings',
      'Audit log',
    ]);
  });

  it('gives a bookkeeper the payroll periods', () => {
    expect(buildNav(makeMe(['BOOKKEEPER'])).map((i) => i.label)).toContain('Payroll periods');
  });

  it('points the dashboard item at the role landing page', () => {
    expect(buildNav(makeMe(['BOOKKEEPER']))[0]?.to).toBe('/bookkeeping');
  });
});

describe('breadcrumbsFor', () => {
  it('names the attendance setup pages', () => {
    expect(breadcrumbsFor('/attendance/schedules')).toEqual(['Attendance', 'Schedules']);
    expect(breadcrumbsFor('/attendance/records')).toEqual(['Attendance', 'Attendance records']);
    expect(breadcrumbsFor('/attendance/discrepancies')).toEqual(['Attendance', 'Discrepancies']);
    expect(breadcrumbsFor('/attendance/unmatched')).toEqual(['Attendance', 'Unmatched logs']);
    expect(breadcrumbsFor('/attendance/import/0190a0b0-0000-7000-8000-000000000009')).toEqual([
      'Attendance',
      'Import DTR',
    ]);
    expect(breadcrumbsFor('/attendance/calendar/0190a0b0-0000-7000-8000-000000000009')).toEqual([
      'Attendance',
      'Employee calendar',
    ]);
    expect(breadcrumbsFor('/attendance/holidays')).toEqual(['Attendance', 'Holidays']);
    expect(breadcrumbsFor('/attendance/periods')).toEqual(['Attendance', 'Payroll periods']);
    expect(breadcrumbsFor('/hr/attendance-policies')).toEqual([
      'Administration',
      'Attendance policies',
    ]);
    expect(breadcrumbsFor('/hr/holiday-pay-rules')).toEqual([
      'Administration',
      'Holiday pay rules',
    ]);
  });

  it('names the organization and people pages', () => {
    expect(breadcrumbsFor('/hr/org/positions')).toEqual([
      'Administration',
      'Organization',
      'Positions',
    ]);
    expect(breadcrumbsFor('/employees')).toEqual(['People', 'Employees']);
    expect(breadcrumbsFor('/employees/import/0190a0b0-0000-7000-8000-000000000009')).toEqual([
      'People',
      'Import employees',
    ]);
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
