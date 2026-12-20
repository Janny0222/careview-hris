import type { MeDto, PermissionKey, RoleCode } from '@careview/shared';
import {
  Building2,
  CalendarClock,
  CalendarHeart,
  CalendarRange,
  ClipboardCheck,
  Coins,
  FileUp,
  ListChecks,
  LayoutDashboard,
  Network,
  SlidersHorizontal,
  ScrollText,
  ShieldCheck,
  TriangleAlert,
  Unlink,
  Upload,
  UserRound,
  Users,
  type LucideIcon,
} from 'lucide-react';

export type NavGroup = 'Overview' | 'People' | 'Attendance' | 'Administration';

export interface NavItem {
  key: string;
  label: string;
  to: string;
  icon: LucideIcon;
  group: NavGroup;
  /** Shown only when the user holds this permission. No permission means everyone. */
  permission?: PermissionKey;
}

/** Highest role first: the first role the user holds decides where they land. */
const LANDING_BY_ROLE: readonly (readonly [RoleCode, string])[] = [
  ['SUPER_ADMIN', '/hr'],
  ['PAYROLL_OFFICER', '/payroll'],
  ['BOOKKEEPER', '/bookkeeping'],
  ['EMPLOYEE', '/me'],
];

export function landingPath(me: MeDto): string {
  for (const [role, path] of LANDING_BY_ROLE) {
    if (me.roles.includes(role)) return path;
  }
  return '/me';
}

/** True when the user holds any role other than EMPLOYEE, i.e. belongs in the back office. */
export function isBackOffice(me: MeDto): boolean {
  return me.roles.some((r) => r !== 'EMPLOYEE');
}

const PEOPLE_ITEMS: readonly Omit<NavItem, 'group'>[] = [
  {
    key: 'employees',
    label: 'Employees',
    to: '/employees',
    icon: UserRound,
    permission: 'employee:read:directory',
  },
  {
    key: 'employee-import',
    label: 'Import employees',
    to: '/employees/import',
    icon: FileUp,
    permission: 'employee:import',
  },
];

const ATTENDANCE_ITEMS: readonly Omit<NavItem, 'group'>[] = [
  {
    key: 'dtr-import',
    label: 'Import DTR',
    to: '/attendance/import',
    icon: Upload,
    permission: 'attendance:import',
  },
  {
    key: 'attendance-records',
    label: 'Attendance records',
    to: '/attendance/records',
    icon: ListChecks,
    permission: 'attendance:read:all',
  },
  {
    key: 'discrepancies',
    label: 'Discrepancies',
    to: '/attendance/discrepancies',
    icon: TriangleAlert,
    permission: 'attendance:read:all',
  },
  {
    key: 'corrections',
    label: 'Correction requests',
    to: '/attendance/corrections',
    icon: ClipboardCheck,
    permission: 'attendance:correction:approve',
  },
  {
    key: 'unmatched-logs',
    label: 'Unmatched logs',
    to: '/attendance/unmatched',
    icon: Unlink,
    permission: 'attendance:manage',
  },
  {
    key: 'schedules',
    label: 'Schedules',
    to: '/attendance/schedules',
    icon: CalendarClock,
    permission: 'schedule:read',
  },
  {
    key: 'holidays',
    label: 'Holidays',
    to: '/attendance/holidays',
    icon: CalendarHeart,
    permission: 'holiday:read',
  },
  {
    key: 'periods',
    label: 'Payroll periods',
    to: '/attendance/periods',
    icon: CalendarRange,
    permission: 'payroll_period:read',
  },
];

const ADMIN_ITEMS: readonly Omit<NavItem, 'group'>[] = [
  { key: 'users', label: 'Users', to: '/hr/users', icon: Users, permission: 'user:read' },
  { key: 'roles', label: 'Roles', to: '/hr/roles', icon: ShieldCheck, permission: 'role:read' },
  {
    key: 'company',
    label: 'Company & Settings',
    to: '/hr/company',
    icon: Building2,
    permission: 'company:read',
  },
  {
    key: 'organization',
    label: 'Organization',
    to: '/hr/org/branches',
    icon: Network,
    permission: 'org:read',
  },
  {
    key: 'attendance-policies',
    label: 'Attendance policies',
    to: '/hr/attendance-policies',
    icon: SlidersHorizontal,
    permission: 'attendance_policy:read',
  },
  {
    key: 'holiday-pay-rules',
    label: 'Holiday pay rules',
    to: '/hr/holiday-pay-rules',
    icon: Coins,
    permission: 'holiday_pay_rule:read',
  },
  { key: 'audit', label: 'Audit log', to: '/hr/audit', icon: ScrollText, permission: 'audit:read' },
];

/** The navigation a user may see, filtered by permission (hidden rather than disabled). */
export function buildNav(me: MeDto): NavItem[] {
  const dashboard: NavItem = {
    key: 'dashboard',
    label: 'Dashboard',
    to: landingPath(me),
    icon: LayoutDashboard,
    group: 'Overview',
  };
  const visible = (items: readonly Omit<NavItem, 'group'>[], group: NavGroup): NavItem[] =>
    items
      .filter((item) => !item.permission || me.permissions.includes(item.permission))
      .map((item): NavItem => ({ ...item, group }));
  return [
    dashboard,
    ...visible(PEOPLE_ITEMS, 'People'),
    ...visible(ATTENDANCE_ITEMS, 'Attendance'),
    ...visible(ADMIN_ITEMS, 'Administration'),
  ];
}

/** Page titles for breadcrumbs, keyed by path. The last crumb is the page itself. */
const CRUMBS: Record<string, string[]> = {
  '/hr': ['HR dashboard'],
  '/payroll': ['Payroll dashboard'],
  '/bookkeeping': ['Bookkeeping dashboard'],
  '/hr/users': ['Administration', 'Users'],
  '/hr/roles': ['Administration', 'Roles'],
  '/hr/company': ['Administration', 'Company & Settings'],
  '/hr/audit': ['Administration', 'Audit log'],
  '/hr/org/branches': ['Administration', 'Organization', 'Branches'],
  '/hr/org/departments': ['Administration', 'Organization', 'Departments'],
  '/hr/org/positions': ['Administration', 'Organization', 'Positions'],
  '/hr/org/cost-centers': ['Administration', 'Organization', 'Cost centers'],
  '/hr/org/employment-types': ['Administration', 'Organization', 'Employment types'],
  '/attendance/import': ['Attendance', 'Import DTR'],
  '/attendance/records': ['Attendance', 'Attendance records'],
  '/attendance/calendar': ['Attendance', 'Employee calendar'],
  '/attendance/discrepancies': ['Attendance', 'Discrepancies'],
  '/attendance/corrections': ['Attendance', 'Correction requests'],
  '/attendance/unmatched': ['Attendance', 'Unmatched logs'],
  '/attendance/schedules': ['Attendance', 'Schedules'],
  '/attendance/holidays': ['Attendance', 'Holidays'],
  '/attendance/periods': ['Attendance', 'Payroll periods'],
  '/hr/attendance-policies': ['Administration', 'Attendance policies'],
  '/hr/holiday-pay-rules': ['Administration', 'Holiday pay rules'],
  '/employees': ['People', 'Employees'],
  '/employees/import': ['People', 'Import employees'],
};

export function breadcrumbsFor(pathname: string): string[] {
  const normalised = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  // An open employee record (/employees/0007) sits under the directory.
  // A batch being resumed (/employees/import/<id>) sits under the import page.
  const key = /^\/employees\/import\/[^/]+$/.test(normalised)
    ? '/employees/import'
    : /^\/attendance\/import\/[^/]+$/.test(normalised)
      ? '/attendance/import'
      : /^\/attendance\/calendar\/[^/]+$/.test(normalised)
        ? '/attendance/calendar'
        : /^\/employees\/(?!import$)[^/]+$/.test(normalised)
          ? '/employees'
          : normalised;
  return CRUMBS[key] ?? [];
}
