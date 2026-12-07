import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { FullPageLoader } from '@/components/app/common';
import { AuditLogPage } from '@/features/admin/AuditLogPage';
import { CompanySettingsPage } from '@/features/admin/CompanySettingsPage';
import { RolesPage } from '@/features/admin/RolesPage';
import { UsersPage } from '@/features/admin/UsersPage';
import { ActivatePage } from '@/features/auth/ActivatePage';
import { useMe } from '@/features/auth/api';
import { LoginPage } from '@/features/auth/LoginPage';
import { MfaEnrollPage } from '@/features/auth/MfaEnrollPage';
import { MfaVerifyPage } from '@/features/auth/MfaVerifyPage';
import { RequireAuth } from '@/features/auth/RequireAuth';
import { RequirePermission } from '@/features/auth/RequirePermission';
import { BookkeepingDashboard } from '@/features/dashboard/BookkeepingDashboard';
import { EmployeeHome } from '@/features/dashboard/EmployeeHome';
import { HrDashboard } from '@/features/dashboard/HrDashboard';
import { PayrollDashboard } from '@/features/dashboard/PayrollDashboard';
import { AppShell } from '@/layouts/AppShell';
import { EmployeeShell } from '@/layouts/EmployeeShell';
import { landingPath } from '@/lib/nav';

/** `/` sends a signed-in user to their role's landing page. */
function LandingRedirect() {
  const { data: me } = useMe();
  if (!me) return <FullPageLoader />;
  return <Navigate to={landingPath(me)} replace />;
}

export const routes: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/login/mfa', element: <MfaVerifyPage /> },
  { path: '/login/mfa-enroll', element: <MfaEnrollPage /> },
  { path: '/activate', element: <ActivatePage /> },
  {
    element: <RequireAuth />,
    children: [
      { index: true, element: <LandingRedirect /> },
      {
        element: <AppShell />,
        children: [
          {
            path: '/hr',
            element: (
              <RequirePermission anyRole={['SUPER_ADMIN']}>
                <HrDashboard />
              </RequirePermission>
            ),
          },
          {
            path: '/payroll',
            element: (
              <RequirePermission anyRole={['PAYROLL_OFFICER', 'SUPER_ADMIN']}>
                <PayrollDashboard />
              </RequirePermission>
            ),
          },
          {
            path: '/bookkeeping',
            element: (
              <RequirePermission anyRole={['BOOKKEEPER', 'SUPER_ADMIN']}>
                <BookkeepingDashboard />
              </RequirePermission>
            ),
          },
          {
            path: '/hr/users',
            element: (
              <RequirePermission permission="user:read">
                <UsersPage />
              </RequirePermission>
            ),
          },
          {
            path: '/hr/roles',
            element: (
              <RequirePermission permission="role:read">
                <RolesPage />
              </RequirePermission>
            ),
          },
          {
            path: '/hr/company',
            element: (
              <RequirePermission permission="company:read">
                <CompanySettingsPage />
              </RequirePermission>
            ),
          },
          {
            path: '/hr/audit',
            element: (
              <RequirePermission permission="audit:read">
                <AuditLogPage />
              </RequirePermission>
            ),
          },
        ],
      },
      {
        element: <EmployeeShell />,
        children: [{ path: '/me', element: <EmployeeHome /> }],
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
