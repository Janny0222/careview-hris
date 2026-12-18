import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { createBrowserRouter, Navigate, type RouteObject } from 'react-router';
import { FullPageLoader, InlineLoader } from '@/components/app/common';
import { useMe } from '@/features/auth/api';
import { LoginPage } from '@/features/auth/LoginPage';
import { RequireAuth } from '@/features/auth/RequireAuth';
import { RequirePermission } from '@/features/auth/RequirePermission';
import { AppShell } from '@/layouts/AppShell';
import { EmployeeShell } from '@/layouts/EmployeeShell';
import { landingPath } from '@/lib/nav';
import { RouteErrorPage } from './RouteErrorPage';

/** React.lazy for a named export, so each page lands in its own chunk. */
function lazyPage<M extends Record<string, unknown>, K extends keyof M>(
  load: () => Promise<M>,
  name: K,
) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }));
}

// Sign-in stays in the main chunk: it is the first page most visits see.
const MfaVerifyPage = lazyPage(() => import('@/features/auth/MfaVerifyPage'), 'MfaVerifyPage');
const MfaEnrollPage = lazyPage(() => import('@/features/auth/MfaEnrollPage'), 'MfaEnrollPage');
const ActivatePage = lazyPage(() => import('@/features/auth/ActivatePage'), 'ActivatePage');
const HrDashboard = lazyPage(() => import('@/features/dashboard/HrDashboard'), 'HrDashboard');
const PayrollDashboard = lazyPage(
  () => import('@/features/dashboard/PayrollDashboard'),
  'PayrollDashboard',
);
const BookkeepingDashboard = lazyPage(
  () => import('@/features/dashboard/BookkeepingDashboard'),
  'BookkeepingDashboard',
);
const EmployeeHome = lazyPage(() => import('@/features/dashboard/EmployeeHome'), 'EmployeeHome');
const UsersPage = lazyPage(() => import('@/features/admin/UsersPage'), 'UsersPage');
const RolesPage = lazyPage(() => import('@/features/admin/RolesPage'), 'RolesPage');
const CompanySettingsPage = lazyPage(
  () => import('@/features/admin/CompanySettingsPage'),
  'CompanySettingsPage',
);
const OrgPage = lazyPage(() => import('@/features/org/OrgPage'), 'OrgPage');
const EmployeesPage = lazyPage(() => import('@/features/employees/EmployeesPage'), 'EmployeesPage');
const ImportWizardPage = lazyPage(
  () => import('@/features/employee-imports/ImportWizardPage'),
  'ImportWizardPage',
);
const SchedulesPage = lazyPage(
  () => import('@/features/attendance-setup/SchedulesPage'),
  'SchedulesPage',
);
const HolidaysPage = lazyPage(
  () => import('@/features/attendance-setup/HolidaysPage'),
  'HolidaysPage',
);
const PeriodsPage = lazyPage(
  () => import('@/features/attendance-setup/PeriodsPage'),
  'PeriodsPage',
);
const PoliciesPage = lazyPage(
  () => import('@/features/attendance-setup/PoliciesPage'),
  'PoliciesPage',
);
const PayRulesPage = lazyPage(
  () => import('@/features/attendance-setup/PayRulesPage'),
  'PayRulesPage',
);
const DtrImportWizard = lazyPage(
  () => import('@/features/attendance/DtrImportWizard'),
  'DtrImportWizard',
);
const RecordsPage = lazyPage(() => import('@/features/attendance/RecordsPage'), 'RecordsPage');
const EmployeeAttendanceCalendar = lazyPage(
  () => import('@/features/attendance/EmployeeAttendanceCalendar'),
  'EmployeeAttendanceCalendar',
);
const DiscrepanciesPage = lazyPage(
  () => import('@/features/attendance/DiscrepanciesPage'),
  'DiscrepanciesPage',
);
const CorrectionsInbox = lazyPage(
  () => import('@/features/attendance/CorrectionsInbox'),
  'CorrectionsInbox',
);
const MyAttendancePage = lazyPage(
  () => import('@/features/me/MyAttendancePage'),
  'MyAttendancePage',
);
const UnmatchedLogsPage = lazyPage(
  () => import('@/features/attendance/UnmatchedLogsPage'),
  'UnmatchedLogsPage',
);
const AuditLogPage = lazyPage(() => import('@/features/admin/AuditLogPage'), 'AuditLogPage');

/** Full-screen pages (sign-in flow) load behind a full-page spinner. */
function standalone(node: ReactNode) {
  return <Suspense fallback={<FullPageLoader />}>{node}</Suspense>;
}

/** Pages inside a shell keep the shell on screen while their chunk loads. */
function inShell(node: ReactNode) {
  return <Suspense fallback={<InlineLoader />}>{node}</Suspense>;
}

/** `/` sends a signed-in user to their role's landing page. */
function LandingRedirect() {
  const { data: me } = useMe();
  if (!me) return <FullPageLoader />;
  return <Navigate to={landingPath(me)} replace />;
}

/** Every page, under one pathless root whose errorElement catches render and chunk-load errors. */
const pages: RouteObject[] = [
  { path: '/login', element: <LoginPage /> },
  { path: '/login/mfa', element: standalone(<MfaVerifyPage />) },
  { path: '/login/mfa-enroll', element: standalone(<MfaEnrollPage />) },
  { path: '/activate', element: standalone(<ActivatePage />) },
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
                {inShell(<HrDashboard />)}
              </RequirePermission>
            ),
          },
          {
            path: '/payroll',
            element: (
              <RequirePermission anyRole={['PAYROLL_OFFICER', 'SUPER_ADMIN']}>
                {inShell(<PayrollDashboard />)}
              </RequirePermission>
            ),
          },
          {
            path: '/bookkeeping',
            element: (
              <RequirePermission anyRole={['BOOKKEEPER', 'SUPER_ADMIN']}>
                {inShell(<BookkeepingDashboard />)}
              </RequirePermission>
            ),
          },
          {
            path: '/hr/users',
            element: (
              <RequirePermission permission="user:read">{inShell(<UsersPage />)}</RequirePermission>
            ),
          },
          {
            path: '/hr/roles',
            element: (
              <RequirePermission permission="role:read">{inShell(<RolesPage />)}</RequirePermission>
            ),
          },
          {
            path: '/hr/company',
            element: (
              <RequirePermission permission="company:read">
                {inShell(<CompanySettingsPage />)}
              </RequirePermission>
            ),
          },
          { path: '/hr/org', element: <Navigate to="/hr/org/branches" replace /> },
          {
            path: '/hr/org/:kind',
            element: (
              <RequirePermission permission="org:read">{inShell(<OrgPage />)}</RequirePermission>
            ),
          },
          {
            // Ranks above /employees/:employeeNo, so "import" is never read as an employee number.
            path: '/employees/import/:batchId?',
            element: (
              <RequirePermission permission="employee:import">
                {inShell(<ImportWizardPage />)}
              </RequirePermission>
            ),
          },
          {
            // One route for the directory and the open record, so the filters survive the drawer.
            path: '/employees/:employeeNo?',
            element: (
              <RequirePermission permission="employee:read:directory">
                {inShell(<EmployeesPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/import/:batchId?',
            element: (
              <RequirePermission permission="attendance:import">
                {inShell(<DtrImportWizard />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/records',
            element: (
              <RequirePermission permission="attendance:read:all">
                {inShell(<RecordsPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/calendar/:employeeId?',
            element: (
              <RequirePermission permission="attendance:read:all">
                {inShell(<EmployeeAttendanceCalendar />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/discrepancies',
            element: (
              <RequirePermission permission="attendance:read:all">
                {inShell(<DiscrepanciesPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/corrections',
            element: (
              <RequirePermission permission="attendance:correction:approve">
                {inShell(<CorrectionsInbox />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/unmatched',
            element: (
              <RequirePermission permission="attendance:manage">
                {inShell(<UnmatchedLogsPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/schedules',
            element: (
              <RequirePermission permission="schedule:read">
                {inShell(<SchedulesPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/holidays',
            element: (
              <RequirePermission permission="holiday:read">
                {inShell(<HolidaysPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/attendance/periods',
            element: (
              <RequirePermission permission="payroll_period:read">
                {inShell(<PeriodsPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/hr/attendance-policies',
            element: (
              <RequirePermission permission="attendance_policy:read">
                {inShell(<PoliciesPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/hr/holiday-pay-rules',
            element: (
              <RequirePermission permission="holiday_pay_rule:read">
                {inShell(<PayRulesPage />)}
              </RequirePermission>
            ),
          },
          {
            path: '/hr/audit',
            element: (
              <RequirePermission permission="audit:read">
                {inShell(<AuditLogPage />)}
              </RequirePermission>
            ),
          },
        ],
      },
      {
        element: <EmployeeShell />,
        children: [
          { path: '/me', element: inShell(<EmployeeHome />) },
          {
            path: '/me/attendance',
            element: (
              <RequirePermission permission="self:attendance">
                {inShell(<MyAttendancePage />)}
              </RequirePermission>
            ),
          },
        ],
      },
    ],
  },
  { path: '*', element: <Navigate to="/" replace /> },
];

export const routes: RouteObject[] = [{ errorElement: <RouteErrorPage />, children: pages }];

export function createAppRouter() {
  return createBrowserRouter(routes);
}
