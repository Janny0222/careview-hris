import type { PermissionKey, RoleCode } from '@careview/shared';
import type { ReactNode } from 'react';
import { NoAccess } from '@/components/app/common';
import { landingPath } from '@/lib/nav';
import { useMe } from './api';

type Props = { children: ReactNode } & (
  | { permission: PermissionKey; anyRole?: never }
  | { anyRole: readonly RoleCode[]; permission?: never }
);

/**
 * Renders children only for a user holding `permission` (or any of `anyRole`); otherwise the
 * "You don't have access" page. Authentication itself is RequireAuth's job.
 */
export function RequirePermission({ children, ...gate }: Props) {
  const { data: me } = useMe();
  const allowed =
    !!me &&
    (gate.permission
      ? me.permissions.includes(gate.permission)
      : (gate.anyRole ?? []).some((r) => me.roles.includes(r)));
  if (!allowed) return <NoAccess homeTo={me ? landingPath(me) : '/login'} />;
  return <>{children}</>;
}
