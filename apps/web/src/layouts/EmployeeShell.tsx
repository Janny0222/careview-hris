import type { PermissionKey } from '@careview/shared';
import { Clock, Home, type LucideIcon } from 'lucide-react';
import { NavLink, Outlet } from 'react-router';
import { BrandMark } from '@/components/app/common';
import { useMe } from '@/features/auth/api';
import { cn } from '@/lib/utils';
import { AccountMenu, ThemeMenu } from './AccountMenu';
import { RouteFade, SkipLink } from './AppShell';

interface PortalItem {
  label: string;
  to: string;
  icon: LucideIcon;
  /** Shown only when the user holds this permission. */
  permission?: PermissionKey;
}

/** Home and Attendance so far; Payslips, Leave and Me join as their modules land (doc 09 5.4). */
const PORTAL_ITEMS: PortalItem[] = [
  { label: 'Home', to: '/me', icon: Home },
  { label: 'Attendance', to: '/me/attendance', icon: Clock, permission: 'self:attendance' },
];

/**
 * Employee portal shell (§5.4): no sidebar. Top tabs from 768px, a glass bottom nav below it.
 */
export function EmployeeShell() {
  const { data: me } = useMe();
  if (!me) return null;
  const items = PORTAL_ITEMS.filter((i) => !i.permission || me.permissions.includes(i.permission));

  return (
    <div className="min-h-svh bg-background">
      <SkipLink />
      <header className="sticky top-0 z-20 border-b bg-background">
        <div className="mx-auto flex h-14 max-w-[720px] items-center gap-2.5 px-4">
          <BrandMark />
          <span className="font-heading text-base font-bold tracking-[-0.02em]">Careview</span>
          <div className="ml-auto flex items-center gap-1.5">
            <ThemeMenu />
            <AccountMenu me={me} />
          </div>
        </div>
        <nav aria-label="Portal" className="mx-auto hidden max-w-[720px] gap-1 px-4 md:flex">
          {items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end
              className={({ isActive }) =>
                cn(
                  '-mb-px border-b-2 border-transparent px-3 py-2 font-medium text-text-muted',
                  isActive && 'border-primary text-text',
                )
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </header>
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-[720px] px-4 pt-4 pb-28 text-base outline-none md:pb-12"
      >
        <RouteFade>
          <Outlet />
        </RouteFade>
      </main>
      <nav
        aria-label="Portal (mobile)"
        className="glass fixed inset-x-0 bottom-0 z-20 border-t pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        <ul className="mx-auto flex h-16 max-w-[720px] items-stretch justify-around">
          {items.map(({ label, to, icon: Icon }) => (
            <li key={to} className="flex">
              <NavLink
                to={to}
                end
                className={({ isActive }) =>
                  cn(
                    'flex min-w-16 flex-col items-center justify-center gap-0.5 px-3 text-xs font-medium text-text-muted',
                    isActive && 'text-primary-text',
                  )
                }
              >
                <Icon aria-hidden="true" className="size-5" />
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
