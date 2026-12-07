import type { MeDto, PermissionKey, RoleCode } from '@careview/shared';
import {
  Building2,
  LayoutDashboard,
  ScrollText,
  ShieldCheck,
  Users,
  type LucideIcon,
} from 'lucide-react';

export type NavGroup = 'Overview' | 'Administration';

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
  const admin = ADMIN_ITEMS.filter(
    (item) => !item.permission || me.permissions.includes(item.permission),
  ).map((item): NavItem => ({ ...item, group: 'Administration' }));
  return [dashboard, ...admin];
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
};

export function breadcrumbsFor(pathname: string): string[] {
  const normalised = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return CRUMBS[normalised] ?? [];
}
