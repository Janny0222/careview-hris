import type { PermissionKey } from '@careview/shared';
import {
  activateSchema,
  archiveDocumentSchema,
  createDocumentSchema,
  updateDocumentSchema,
  cancelImportSchema,
  confirmImportSchema,
  createMappingProfileSchema,
  importMappingSchema,
  importRowsQuerySchema,
  listImportsQuerySchema,
  updateMappingProfileSchema,
  dtrMappingSchema,
  dtrProfilesQuerySchema,
  dtrTemplateQuerySchema,
  listDtrImportsQuerySchema,
  confirmDtrImportSchema,
  relinkLogsSchema,
  unmatchedLogsQuerySchema,
  archiveEmployeeSchema,
  archiveOrgSchema,
  bankAccountSchema,
  createEmployeeSchema,
  employmentChangeSchema,
  listEmployeesQuerySchema,
  revealSchema,
  salaryChangeSchema,
  setGovIdsSchema,
  statusChangeSchema,
  updateEmployeeSchema,
  auditListQuerySchema,
  createPeriodSchema,
  attendanceRecordParamsSchema,
  listAttendanceRecordsQuerySchema,
  manualLogsSchema,
  approveAttendanceSchema,
  approveCorrectionSchema,
  createCorrectionSchema,
  listCorrectionsQuerySchema,
  ownCorrectionsQuerySchema,
  rejectCorrectionSchema,
  createLogVoidSchema,
  createResolutionSchema,
  listDiscrepanciesQuerySchema,
  logVoidParamsSchema,
  removalReasonSchema,
  reopenAttendanceSchema,
  ownAttendanceQuerySchema,
  processAttendanceSchema,
  activatePayRuleSchema,
  activatePolicySchema,
  createHolidaySchema,
  createPayRuleSchema,
  createPolicySchema,
  listHolidaysQuerySchema,
  listPayRulesQuerySchema,
  ownHolidaysQuerySchema,
  retirePayRuleSchema,
  updateHolidaySchema,
  updatePayRuleSchema,
  updatePolicySchema,
  archiveScheduleSchema,
  createScheduleAssignmentSchema,
  createScheduleOverrideSchema,
  createScheduleSchema,
  listScheduleAssignmentsQuerySchema,
  listScheduleOverridesQuerySchema,
  listSchedulesQuerySchema,
  resolvedScheduleQuerySchema,
  updateScheduleAssignmentSchema,
  updateScheduleSchema,
  listPeriodsQuerySchema,
  updatePeriodSchema,
  listOrgQuerySchema,
  orgCreateDocsSchema,
  orgKindSchema,
  orgUpdateDocsSchema,
  loginRequestSchema,
  assignRolesSchema,
  createUserSchema,
  listUsersQuerySchema,
  mfaDisableSchema,
  mfaVerifyLoginSchema,
  settingKeySchema,
  totpSchema,
  updateCompanySchema,
  updateSettingSchema,
  updateUserSchema,
  userStatusChangeSchema,
} from '@careview/validation';
import { z } from 'zod';
import type { SessionScope } from '../modules/auth/auth.models.ts';
import { listEnvelope, type RouteDocs } from './route-docs.ts';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

const idParam = z.object({ id: z.uuid() });
const documentParams = z.object({ id: z.uuid(), docId: z.uuid() });
const ownDocumentParams = z.object({ docId: z.uuid() });
const settingKeyParam = z.object({ key: settingKeySchema });
const orgKindParam = z.object({ kind: orgKindSchema });
const orgRecordParams = z.object({ kind: orgKindSchema, id: z.uuid() });

export interface RouteRef {
  method: HttpMethod;
  /** Full path, as Express sees it (e.g. `/api/v1/users/:id`). */
  path: string;
  /** OpenAPI metadata: `generateOpenApi()` emits every route from this. */
  docs: RouteDocs;
}

export type RouteSpec = RouteRef &
  (
    | {
        /** `null`: any authenticated caller, no permission needed. */
        permission: PermissionKey | null;
        /** Restricted session scopes accepted in addition to FULL. */
        scopes?: readonly SessionScope[];
        selfAuthenticated?: never;
      }
    | {
        permission: null;
        scopes?: never;
        /**
         * The handler identifies the caller's own session itself, so `authenticate` is not run.
         * Only for logout, which must work with an expired access token (cv_rt fallback).
         */
        selfAuthenticated: true;
      }
  );

/** The only `/api/v1` routes reachable without a session. Everything else is in the registry. */
export const PUBLIC_ROUTES: readonly RouteRef[] = [
  {
    method: 'POST',
    path: '/api/v1/auth/login',
    docs: {
      summary: 'Log in with email and password',
      description:
        'Sets the cv_at, cv_rt and cv_csrf cookies on success. Returns mfaRequired or mfaEnrollmentRequired when a second step is needed.',
      body: loginRequestSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/refresh',
    docs: {
      summary: 'Rotate the session using the cv_rt refresh cookie',
      description: 'No body. Reads cv_rt and sets fresh cookies.',
    },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/activate',
    docs: {
      summary: 'Activate an account with an activation token and a new password',
      body: activateSchema,
      status: 204,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/mfa/verify-login',
    docs: {
      summary: 'Complete login with a TOTP or recovery code',
      body: mfaVerifyLoginSchema,
    },
  },
];

/**
 * The permission matrix: single source of truth. `createApp` mounts every protected route
 * through it (authenticate + requirePermission are added from here) and refuses to start if a
 * route is missing from it or an entry is never mounted.
 */
export const routeRegistry: readonly RouteSpec[] = [
  // Auth: the caller's own session.
  {
    method: 'POST',
    path: '/api/v1/auth/logout',
    permission: null,
    selfAuthenticated: true,
    docs: {
      summary: 'Log out and clear the session cookies',
      description: 'Works with an expired access token (falls back to cv_rt).',
      status: 204,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/auth/me',
    permission: null,
    scopes: ['MFA_ENROLL'],
    docs: { summary: 'The signed-in user, roles and permissions' },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/sessions/revoke-all',
    permission: null,
    docs: { summary: "Revoke all of the caller's other sessions" },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/mfa/enroll/start',
    permission: null,
    scopes: ['MFA_ENROLL'],
    docs: { summary: 'Start TOTP enrollment (returns the secret and otpauth URI)' },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/mfa/enroll/confirm',
    permission: null,
    scopes: ['MFA_ENROLL'],
    docs: {
      summary: 'Confirm TOTP enrollment and receive the recovery codes',
      body: totpSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/auth/mfa/disable',
    permission: 'session:revoke_any',
    docs: { summary: "Reset another user's MFA", body: mfaDisableSchema, status: 204 },
  },

  // Users and roles.
  {
    method: 'GET',
    path: '/api/v1/users',
    permission: 'user:read',
    docs: { summary: 'List users', query: listUsersQuerySchema, response: listEnvelope },
  },
  {
    method: 'POST',
    path: '/api/v1/users',
    permission: 'user:create',
    docs: {
      summary: 'Create a user; returns the one-time activation link (shown once)',
      body: createUserSchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/users/:id',
    permission: 'user:update',
    docs: {
      summary: "Update a user's email or employee link (optimistic version check)",
      params: idParam,
      body: updateUserSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/users/:id/disable',
    permission: 'user:disable',
    docs: { summary: 'Disable a user', params: idParam, body: userStatusChangeSchema },
  },
  {
    method: 'POST',
    path: '/api/v1/users/:id/enable',
    permission: 'user:disable',
    docs: { summary: 'Re-enable a user', params: idParam, body: userStatusChangeSchema },
  },
  {
    method: 'PUT',
    path: '/api/v1/users/:id/roles',
    permission: 'role:assign',
    docs: {
      summary: "Replace a user's roles",
      description:
        'Rejected with 422 MIN_SUPER_ADMINS if it would leave fewer than two Super Admins.',
      params: idParam,
      body: assignRolesSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/users/:id/sessions/revoke',
    permission: 'session:revoke_any',
    docs: { summary: 'Revoke all sessions of a user', params: idParam },
  },
  {
    method: 'GET',
    path: '/api/v1/roles',
    permission: 'role:read',
    docs: { summary: 'List roles', response: listEnvelope },
  },

  // Company profile and system settings.
  {
    method: 'GET',
    path: '/api/v1/company',
    permission: 'company:read',
    docs: { summary: 'Get the company profile' },
  },
  {
    method: 'PUT',
    path: '/api/v1/company',
    permission: 'company:update',
    docs: {
      summary: 'Update the company profile',
      description: 'Rejected with 409 VERSION_CONFLICT when the version is stale.',
      body: updateCompanySchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/settings',
    permission: 'settings:read',
    docs: { summary: 'List system settings' },
  },
  {
    method: 'PUT',
    path: '/api/v1/settings/:key',
    permission: 'settings:update',
    docs: {
      summary: 'Update one system setting',
      description:
        "The value is validated against the key's own schema; 409 VERSION_CONFLICT when stale.",
      params: settingKeyParam,
      body: updateSettingSchema,
    },
  },

  // Organization master data. An unknown :kind is 404.
  {
    method: 'GET',
    path: '/api/v1/org/:kind',
    permission: 'org:read',
    docs: {
      summary: 'List branches, departments, positions, cost centers or employment types',
      params: orgKindParam,
      query: listOrgQuerySchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/org/:kind',
    permission: 'org:manage',
    docs: {
      summary: 'Create an organization record',
      description: 'The body depends on :kind. 409 CONFLICT when the code is already in use.',
      params: orgKindParam,
      body: orgCreateDocsSchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/org/:kind/:id',
    permission: 'org:manage',
    docs: {
      summary: 'Update an organization record (optimistic version check)',
      description: 'The body depends on :kind. 409 VERSION_CONFLICT when the version is stale.',
      params: orgRecordParams,
      body: orgUpdateDocsSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/org/:kind/:id/archive',
    permission: 'org:manage',
    docs: {
      summary: 'Archive an organization record; its code can then be reused',
      params: orgRecordParams,
      body: archiveOrgSchema,
    },
  },

  // Payroll periods (Phase 4, minimal). A date inside an APPROVED period is locked for attendance
  // writes (409 PERIOD_LOCKED). Periods never overlap (409 PERIOD_OVERLAP).
  {
    method: 'GET',
    path: '/api/v1/payroll-periods',
    permission: 'payroll_period:read',
    docs: {
      summary: 'List payroll periods overlapping an optional date range',
      query: listPeriodsQuerySchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/payroll-periods',
    permission: 'payroll_period:manage',
    docs: {
      summary: 'Create a payroll period',
      description:
        '409 PERIOD_OVERLAP when the dates overlap another period; 409 CONFLICT when the code is in use.',
      body: createPeriodSchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/payroll-periods/:id',
    permission: 'payroll_period:manage',
    docs: {
      summary: 'Update a payroll period (optimistic version check)',
      description:
        '409 PERIOD_LOCKED when the period attendance is APPROVED; 409 PERIOD_OVERLAP; 409 VERSION_CONFLICT when the version is stale.',
      params: idParam,
      body: updatePeriodSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/payroll-periods/:id/approve-attendance',
    permission: 'attendance:period:approve',
    docs: {
      summary: 'Approve the period attendance (background job); its dates are then locked',
      description:
        'Answers 202 { jobId } (a job already queued for the period answers its id). 404 for an unknown period; 409 INVALID_STATE when already approved; 409 VERSION_CONFLICT on a stale version. The job (queue attendance-period-approve) processes the whole period, then in one transaction holding the period row lock re-checks the version and that every record is current, and requires zero open discrepancies and zero unmatched logs in the period (unless acceptUnmatched with a reason). Job result: { approved: true, period, recordsApproved, counts } (APPROVED, every record approved, audited as payroll_period.attendance_approved) or { approved: false, code: OPEN_DISCREPANCIES, counts }, or { approved: false, code: PROCESSING_ERRORS, errors } when a date has no attendance policy in force (it gets no record), or VERSION_CONFLICT / ALREADY_APPROVED; a blocked period stays OPEN. Afterwards every attendance write on its dates is 409 PERIOD_LOCKED.',
      params: idParam,
      body: approveAttendanceSchema,
      status: 202,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/payroll-periods/:id/reopen-attendance',
    permission: 'attendance:period:approve',
    docs: {
      summary: 'Reopen an approved period attendance (reason required)',
      description:
        'APPROVED -> OPEN; its records become unapproved and are re-processed in the background. Audited as payroll_period.attendance_reopened. 409 INVALID_STATE unless APPROVED; 404 for an unknown period.',
      params: idParam,
      body: reopenAttendanceSchema,
    },
  },

  // Work schedules, assignments and overrides (Phase 4). Resolution: override > employee >
  // department > branch assignment. Writes touching a date in an APPROVED period for an affected
  // employee answer 409 PERIOD_LOCKED; every write recomputes unlocked daily records.
  {
    method: 'GET',
    path: '/api/v1/schedules',
    permission: 'schedule:read',
    docs: {
      summary: 'List work schedules (without days)',
      query: listSchedulesQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/schedules',
    permission: 'schedule:manage',
    docs: {
      summary: 'Create a work schedule with its days',
      description:
        'FIXED and FLEXIBLE use ISO weekdays 1-7 as dayKey; ROTATING uses 1..rotationLengthDays. Every day key must be listed exactly once, rest days included (explicit isRestDay). 409 CONFLICT when the code is in use.',
      body: createScheduleSchema,
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/schedules/:id',
    permission: 'schedule:read',
    docs: { summary: 'A work schedule with its days', params: idParam },
  },
  {
    method: 'PATCH',
    path: '/api/v1/schedules/:id',
    permission: 'schedule:manage',
    docs: {
      summary: 'Update a work schedule; days, when sent, replace the whole set',
      description:
        'Code, shift type and rotation length cannot change. 409 VERSION_CONFLICT when the version is stale. Recomputes unlocked daily records of everyone assigned.',
      params: idParam,
      body: updateScheduleSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/schedules/:id/archive',
    permission: 'schedule:manage',
    docs: {
      summary: 'Archive a work schedule (it can no longer be assigned)',
      description: '409 VERSION_CONFLICT when the version is stale.',
      params: idParam,
      body: archiveScheduleSchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/schedule-assignments',
    permission: 'schedule:read',
    docs: {
      summary: 'List schedule assignments (filter by target, schedule or date range)',
      query: listScheduleAssignmentsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/schedule-assignments',
    permission: 'schedule:manage',
    docs: {
      summary: 'Assign a schedule to an employee, department or branch for a date range',
      description:
        '409 SCHEDULE_OVERLAP when the target already has an assignment in the range; 409 PERIOD_LOCKED for an employee assignment touching a locked date; rotationAnchorDate is required for ROTATING schedules only.',
      body: createScheduleAssignmentSchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/schedule-assignments/:id',
    permission: 'schedule:manage',
    docs: {
      summary: 'Change an assignment (schedule, dates, anchor; version check)',
      description:
        '409 SCHEDULE_OVERLAP; 409 PERIOD_LOCKED when an employee assignment change touches a locked date; 409 VERSION_CONFLICT.',
      params: idParam,
      body: updateScheduleAssignmentSchema,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/schedule-assignments/:id',
    permission: 'schedule:manage',
    docs: {
      summary: 'Delete an assignment that never covered a locked date',
      description:
        '409 PERIOD_LOCKED when it covered a locked date: end-date it with PATCH instead.',
      params: idParam,
      status: 204,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/schedule-overrides',
    permission: 'schedule:read',
    docs: {
      summary: 'List single-day schedule overrides',
      query: listScheduleOverridesQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/schedule-overrides',
    permission: 'schedule:manage',
    docs: {
      summary: 'Override one employee shift (or rest day) on one date',
      description:
        '409 PERIOD_LOCKED when the date is in an approved period; 409 CONFLICT when the employee already has an override that day.',
      body: createScheduleOverrideSchema,
      status: 201,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/schedule-overrides/:id',
    permission: 'schedule:manage',
    docs: {
      summary: 'Remove a schedule override',
      description: '409 PERIOD_LOCKED when the date is in an approved period.',
      params: idParam,
      status: 204,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employees/:id/schedule',
    permission: 'schedule:read',
    docs: {
      summary: "An employee's resolved shifts for each date of a range (max 62 days)",
      description: 'Each item is { date, shift } with shift null when nothing applies.',
      params: idParam,
      query: resolvedScheduleQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/schedule',
    permission: 'self:attendance',
    docs: {
      summary: "The signed-in employee's own resolved shifts (max 62 days)",
      description: '404 when the account is not linked to an employee.',
      query: resolvedScheduleQuerySchema,
      response: listEnvelope,
    },
  },

  // Holiday calendar, attendance policy versions and holiday pay rule versions (Phase 4).
  // Holiday and policy writes recompute unlocked daily records; pay rules are stored multipliers
  // only (DRAFT until a second person activates them) and no computation reads them yet.
  {
    method: 'GET',
    path: '/api/v1/holidays',
    permission: 'holiday:read',
    docs: {
      summary: 'List holidays (filter by year or date range, branch, type)',
      description: 'With branchId: national rows plus that branch local holidays.',
      query: listHolidaysQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/holidays',
    permission: 'holiday:manage',
    docs: {
      summary: 'Add a holiday',
      description:
        'LOCAL needs branchId and only LOCAL has one; REGULAR and SPECIAL_* need sourceReference (the proclamation). A double regular holiday is two rows with different names. 409 CONFLICT on the same date, branch and name.',
      body: createHolidaySchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/holidays/:id',
    permission: 'holiday:manage',
    docs: {
      summary: 'Change a holiday (type is fixed; version check)',
      description: '409 VERSION_CONFLICT when the version is stale; 409 CONFLICT on a duplicate.',
      params: idParam,
      body: updateHolidaySchema,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/holidays/:id',
    permission: 'holiday:manage',
    docs: { summary: 'Delete a holiday', params: idParam, status: 204 },
  },
  {
    method: 'GET',
    path: '/api/v1/me/holidays',
    permission: 'self:attendance',
    docs: {
      summary: "The signed-in employee's holidays for a year",
      description:
        'National and company holidays plus local holidays of the branch the employee belonged to on that date. 404 when the account is not linked to an employee.',
      query: ownHolidaysQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-policies',
    permission: 'attendance_policy:read',
    docs: { summary: 'List attendance policy versions, newest first', response: listEnvelope },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance-policies',
    permission: 'attendance_policy:manage',
    docs: {
      summary: 'Create the next attendance policy version (inactive until activated)',
      body: createPolicySchema,
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-policies/:id',
    permission: 'attendance_policy:read',
    docs: { summary: 'An attendance policy version', params: idParam },
  },
  {
    method: 'PATCH',
    path: '/api/v1/attendance-policies/:id',
    permission: 'attendance_policy:manage',
    docs: {
      summary: 'Edit an attendance policy version that is not yet active',
      description:
        '409 INVALID_STATE once active (create a new version instead); 409 VERSION_CONFLICT when the version is stale.',
      params: idParam,
      body: updatePolicySchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance-policies/:id/activate',
    permission: 'attendance_policy:manage',
    docs: {
      summary: 'Activate an attendance policy version',
      description:
        'An open-ended version closes the previous open-ended one the day before its validFrom (audited as attendance_policy.closed). A bounded version never closes anything, so inside an open-ended active version it is 409 POLICY_OVERLAP when the dates overlap another active version; 409 INVALID_STATE when already active. Recomputes unlocked daily records in its dates.',
      params: idParam,
      body: activatePolicySchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/holiday-pay-rules',
    permission: 'holiday_pay_rule:read',
    docs: {
      summary: 'List holiday pay rule versions (filter by status)',
      query: listPayRulesQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/holiday-pay-rules',
    permission: 'holiday_pay_rule:manage',
    docs: {
      summary: 'Create the next holiday pay rule version as a DRAFT',
      description: 'Multipliers are decimal strings for every day type.',
      body: createPayRuleSchema,
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/holiday-pay-rules/:id',
    permission: 'holiday_pay_rule:read',
    docs: { summary: 'A holiday pay rule version', params: idParam },
  },
  {
    method: 'PATCH',
    path: '/api/v1/holiday-pay-rules/:id',
    permission: 'holiday_pay_rule:manage',
    docs: {
      summary: 'Edit a DRAFT holiday pay rule',
      description:
        '409 INVALID_STATE unless DRAFT; 409 VERSION_CONFLICT when the version is stale.',
      params: idParam,
      body: updatePayRuleSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/holiday-pay-rules/:id/activate',
    permission: 'holiday_pay_rule:activate',
    docs: {
      summary: 'Activate a DRAFT holiday pay rule (maker-checker)',
      description:
        '409 SAME_AUTHOR when the caller created or edited the draft; 409 POLICY_OVERLAP when the dates overlap another active version (a bounded version cannot sit inside an open-ended active one); 409 INVALID_STATE unless DRAFT. 400 unless verifiedAgainstSource is true and sourceReference is a new reference (10+ characters, not the NOT VALIDATED marker). The old and new reference are audited.',
      params: idParam,
      body: activatePayRuleSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/holiday-pay-rules/:id/retire',
    permission: 'holiday_pay_rule:manage',
    docs: {
      summary: 'Retire an ACTIVE holiday pay rule',
      description: '409 INVALID_STATE unless ACTIVE.',
      params: idParam,
      body: retirePayRuleSchema,
    },
  },

  // Daily attendance records (Phase 4): computed by the attendance-process job from live logs −
  // voids + resolution. Dates in an APPROVED payroll period are never rewritten.
  {
    method: 'GET',
    path: '/api/v1/attendance/records',
    permission: 'attendance:read:all',
    docs: {
      summary:
        'List daily attendance records (max 62 days; filter by employee, branch, department, status, flag)',
      description:
        "Branch and department are the employee's own on each record's date (employment history).",
      query: listAttendanceRecordsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance/records/:employeeId/:workDate',
    permission: 'attendance:read:all',
    docs: {
      summary: 'One daily record with the logs it used and ignored, its adjustments and resolution',
      description: '404 when the day has no record.',
      params: attendanceRecordParamsSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/process',
    permission: 'attendance:manage',
    docs: {
      summary: 'Process a date range (max 62 days) in background jobs of 50 employees',
      description:
        'Without employeeIds: every employee active for processing in the range. Answers 202 { jobIds, lockedDates }: locked dates (APPROVED periods) are skipped; 409 PERIOD_LOCKED when every date is locked.',
      body: processAttendanceSchema,
      status: 202,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/manual-logs',
    permission: 'attendance:manage',
    docs: {
      summary: 'Enter IN/OUT logs by hand for one work date (audited), then process that day',
      description:
        'Times without an offset are Asia/Manila; each must be on the work date or the next day. 409 PERIOD_LOCKED when the work date is locked; 409 LOG_EXISTS when the same time and type is already stored; 409 EMPLOYEE_SEPARATED when the employee (archived or not) is not active for processing on the work date; 404 for an unknown employee. D-1 and D+1 are recomputed where they have a record.',
      body: manualLogsSchema,
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance/discrepancies',
    permission: 'attendance:read:all',
    docs: {
      summary: 'The discrepancy queue of a period (periodId) or a date range (max 62 days)',
      description:
        'Days on unlocked dates whose record is PENDING_REVIEW or flagged OT_UNAPPROVED, NO_SCHEDULE, STRAY_LOG or AMBIGUOUS_ATTRIBUTION, unless the day resolution clears that kind (ACCEPT_AS_IS clears all; ACCEPT_UNAPPROVED_OT only OT_UNAPPROVED; MARK_ABSENT and EXCUSED all but OT_UNAPPROVED, and they do not clear PENDING_REVIEW when paired logs contradict them). Each row lists its kinds. Besides data and meta: range and counts per kind (ignoring the kind filter) plus UNMATCHED_LOG, the live logs without an employee dated in the range (a count only, never filtered by branch).',
      query: listDiscrepanciesQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/resolutions',
    permission: 'attendance:manage',
    docs: {
      summary:
        'Resolve a day (ACCEPT_AS_IS, MARK_ABSENT, EXCUSED, ACCEPT_UNAPPROVED_OT), then recompute it',
      description:
        'One per employee and day: another is 409 RESOLUTION_EXISTS unless replace is true (audited with before and after). 404 when the day has no record; 409 PERIOD_LOCKED on a locked date. Writes an adjustment row and audits attendance.resolved. Answers 201 { resolution, record, process }.',
      body: createResolutionSchema,
      status: 201,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/attendance/resolutions/:id',
    permission: 'attendance:manage',
    docs: {
      summary: 'Delete a day resolution (reason required), then recompute the day',
      description:
        '404 when unknown; 409 PERIOD_LOCKED on a locked date. Audited as attendance.resolution_deleted. Answers { record, process }.',
      params: idParam,
      body: removalReasonSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/log-voids',
    permission: 'attendance:manage',
    docs: {
      summary: 'Void a raw log (it stays stored), then recompute its day',
      description:
        'Its day is the work date of the record that used it (an overnight OUT counts on the day before), else its own date; 409 PERIOD_LOCKED when either is locked. 409 LOG_ALREADY_VOIDED; 409 INVALID_STATE for a log without an employee; 404 unknown log. The reason may not start with "superseded by batch " (reserved for imports, 400). Audited as attendance.log_voided. Answers 201 { void, workDate, record, process }.',
      body: createLogVoidSchema,
      status: 201,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/attendance/log-voids/:logId',
    permission: 'attendance:manage',
    docs: {
      summary: 'Remove a manual void (reason required): the log is live again',
      description:
        '404 when the log is unknown or not voided; 409 INVALID_STATE for a void an import wrote when it superseded the log; 409 PERIOD_LOCKED on a locked date. Audited as attendance.log_unvoided. Answers { workDate, record, process }.',
      params: logVoidParamsSchema,
      body: removalReasonSchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance/unmatched-logs',
    permission: 'attendance:manage',
    docs: {
      summary: 'Imported logs whose employee number matched no employee, grouped by number',
      description:
        'Each group: employeeNoRaw, logCount, firstAt/lastAt (Manila wall time), batchIds, and employee (the live employee the number matches now, so a relink would link them; else null).',
      query: unmatchedLogsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/unmatched-logs/relink',
    permission: 'attendance:manage',
    docs: {
      summary: 'Link unmatched logs to the employee whose number now matches',
      description:
        'Every unmatched number, or only employeeNoRaw. Only employee_id changes (the one UPDATE raw logs allow). Logs on a locked date (skippedLocked) or dated before the hire or after the separation (skippedNotEmployed) stay unmatched. Audited per employee as dtr.relinked; then processing of those employees over the range of each batch their logs came from. Answers { linked, skippedLocked, skippedNotEmployed, employees, jobIds }.',
      body: relinkLogsSchema,
    },
  },
  // Correction requests (Task 11): the review inbox. Deciding never voids a log; the reviewer
  // voids logs separately. A reviewer cannot decide a request of their own employee record.
  {
    method: 'GET',
    path: '/api/v1/attendance/corrections',
    permission: 'attendance:correction:approve',
    docs: {
      summary: 'Correction requests, newest first (filter by status)',
      query: listCorrectionsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance/corrections/:id',
    permission: 'attendance:correction:approve',
    docs: {
      summary: 'One correction request with the live record of its day ({ request, record })',
      params: idParam,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance/corrections/:id/proof',
    permission: 'attendance:correction:approve',
    docs: {
      summary: 'Download the proof file of a correction request',
      description:
        'Streams the file as an attachment (no-store, nosniff). 404 when the request has no proof; 409 FILE_NOT_AVAILABLE unless the scan marked it CLEAN. Audited as attendance.correction_proof_downloaded.',
      params: idParam,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/corrections/:id/approve',
    permission: 'attendance:correction:approve',
    docs: {
      summary: 'Approve a pending correction: add its CORRECTION logs, then recompute the day',
      description:
        "One adjustment row per log (source CORRECTION_REQUEST) and an attendance.correction_approved audit row; nothing is voided. 409 SAME_AUTHOR when the request is for the reviewer's own employee record; 409 INVALID_STATE unless PENDING; 409 VERSION_CONFLICT on a stale version; 409 PERIOD_LOCKED when the work date or a log date is locked; 409 EMPLOYEE_SEPARATED when the employee is not active for processing on the work date; a requested time that already exists as a live log of the employee is skipped (adjustment field log_already_stored, audit after.skipped); 409 LOG_EXISTS when a requested time matches a voided log of the employee (any source or device) or an unlinked log holding the same key (the void is never undone). Answers { request, record, process }.",
      params: idParam,
      body: approveCorrectionSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance/corrections/:id/reject',
    permission: 'attendance:correction:approve',
    docs: {
      summary: 'Reject a pending correction (the note is shown to the employee)',
      description:
        '409 SAME_AUTHOR, INVALID_STATE and VERSION_CONFLICT as for approve. Audited as attendance.correction_rejected. Answers { request }.',
      params: idParam,
      body: rejectCorrectionSchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/attendance',
    permission: 'self:attendance',
    docs: {
      summary: "The signed-in employee's own daily records (max 62 days)",
      description: '404 when the account is not linked to an employee.',
      query: ownAttendanceQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/attendance/current-period',
    permission: 'self:attendance',
    docs: {
      summary: 'The payroll period covering today (Asia/Manila), for the portal cutoff tile',
      description:
        'Answers { period: { id, startDate, endDate, status } } for any status, or { period: null } when no period covers today. Nothing else about the period (pay date, frequency, approver) is shown to an employee.',
    },
  },
  // The employee's own correction requests. A request :id is always looked up with
  // employee_id = the session's employee: another employee's request is 404, never 403.
  {
    method: 'POST',
    path: '/api/v1/me/attendance/corrections',
    permission: 'self:attendance',
    docs: {
      summary: 'File a correction request for one own work date (optional proof file)',
      description:
        'JSON, or multipart/form-data with the fields below (logs as JSON text) and an optional proof file part (PDF, PNG or JPEG whose content matches the extension, at most 5 MB: 422 FILE_REJECTED, 413 PAYLOAD_TOO_LARGE). The date must be today or earlier and have an own record or be a scheduled workday (400 otherwise); each log is on the work date or the next day, not in the future, and listed once (the same time and type twice is 400). 409 PERIOD_LOCKED on a locked date; 409 CORRECTION_EXISTS while another request for that date is PENDING; 404 when the account is not linked to an employee. Fields naming an employee are ignored. Answers 201 { request }.',
      body: createCorrectionSchema,
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/attendance/corrections',
    permission: 'self:attendance',
    docs: {
      summary: "The signed-in employee's own correction requests, newest first",
      description:
        'Each shows its status and the reviewer note. 404 when the account is not linked to an employee.',
      query: ownCorrectionsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/me/attendance/corrections/:id/cancel',
    permission: 'self:attendance',
    docs: {
      summary: 'Cancel an own pending correction request',
      description:
        "404 unless the request is the caller's own; 409 INVALID_STATE once it is decided or cancelled. Audited as attendance.correction_cancelled. Answers { request }.",
      params: idParam,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/attendance/corrections/:id/proof',
    permission: 'self:attendance',
    docs: {
      summary: 'Download the proof file of an own correction request',
      description:
        "404 unless the request is the caller's own and has a proof; 409 FILE_NOT_AVAILABLE unless the scan marked it CLEAN. Audited as attendance.correction_proof_downloaded.",
      params: idParam,
    },
  },

  // Employees (201 file). Current assignment and status are the history rows covering today
  // (Asia/Manila). Gov IDs and bank accounts are always masked to `{ last4 }`; birthDate,
  // address and currentSalary need employee:read:sensitive.
  {
    method: 'GET',
    path: '/api/v1/employees',
    permission: 'employee:read:directory',
    docs: {
      summary: 'Employee directory (search, filter, sort, paginate)',
      query: listEmployeesQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employees',
    permission: 'employee:create',
    docs: {
      summary: 'Create an employee with the starting assignment, status and salary',
      description:
        '400 VALIDATION_FAILED {field:"employeeNo"} when the number fails employee.numberPattern; 409 CONFLICT {field} for a duplicate employee number, company email or gov ID.',
      body: createEmployeeSchema,
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employees/:id',
    permission: 'employee:read:all',
    docs: { summary: 'Get an employee (masked IDs)', params: idParam },
  },
  {
    method: 'PATCH',
    path: '/api/v1/employees/:id',
    permission: 'employee:update',
    docs: {
      summary: "Update an employee's personal fields (optimistic version check)",
      description: '409 VERSION_CONFLICT when the version is stale.',
      params: idParam,
      body: updateEmployeeSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/archive',
    permission: 'employee:archive',
    docs: { summary: 'Archive an employee', params: idParam, body: archiveEmployeeSchema },
  },
  {
    method: 'GET',
    path: '/api/v1/employees/:id/history',
    permission: 'employee:read:all',
    docs: {
      summary: 'Employee timeline: HIRED, TRANSFER, STATUS and SALARY events',
      description: 'SALARY events are included only with employee:read:sensitive.',
      params: idParam,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/employment',
    permission: 'employee:update',
    docs: {
      summary: 'Change the assignment from a date',
      description:
        'Same date as the latest row corrects it; an earlier date is 409 EFFECTIVE_DATE_CONFLICT.',
      params: idParam,
      body: employmentChangeSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/status',
    permission: 'employee:update',
    docs: {
      summary: 'Change the employment status from a date',
      description:
        'Same date as the latest row corrects it; an earlier date is 409 EFFECTIVE_DATE_CONFLICT.',
      params: idParam,
      body: statusChangeSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/salary',
    permission: 'employee:update',
    docs: {
      summary: 'Change the salary from a date (reason required)',
      description:
        'Same date as the latest row corrects it; an earlier date is 409 EFFECTIVE_DATE_CONFLICT. baseRate is a decimal string.',
      params: idParam,
      body: salaryChangeSchema,
    },
  },
  {
    method: 'PUT',
    path: '/api/v1/employees/:id/gov-ids',
    permission: 'employee:update',
    docs: {
      summary: 'Set or clear government IDs (reason required)',
      description: '409 CONFLICT {field} when another employee has the same ID.',
      params: idParam,
      body: setGovIdsSchema,
    },
  },
  {
    method: 'PUT',
    path: '/api/v1/employees/:id/bank-account',
    permission: 'employee:update',
    docs: {
      summary: 'Set the primary payroll bank account from a date (reason required)',
      params: idParam,
      body: bankAccountSchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employees/:id/salary-history',
    permission: 'employee:read:sensitive',
    docs: { summary: 'Salary history, newest first', params: idParam },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/reveal',
    permission: 'employee:read:sensitive',
    docs: {
      summary: 'Reveal one full government ID or bank account number',
      description:
        'Returns { value }. Audited as employee.sensitive_revealed with the field and reason, never the value.',
      params: idParam,
      body: revealSchema,
    },
  },

  // Employee documents. Uploads are quarantined (scanStatus PENDING) until the scan job marks them
  // CLEAN; only a CLEAN file can be downloaded. A document of another employee is 404.
  {
    method: 'GET',
    path: '/api/v1/employees/:id/documents',
    permission: 'employee:document:read',
    docs: { summary: "List an employee's live documents", params: idParam, response: listEnvelope },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/documents',
    permission: 'employee:document:manage',
    docs: {
      summary: 'Upload a document (multipart: file, title, category, employeeVisible)',
      description:
        'multipart/form-data. Only PDF, PNG and JPEG whose content matches the extension (422 FILE_REJECTED otherwise); 413 PAYLOAD_TOO_LARGE over the upload limit. Answers 201 with scanStatus PENDING.',
      params: idParam,
      body: createDocumentSchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/employees/:id/documents/:docId',
    permission: 'employee:document:manage',
    docs: {
      summary: 'Update a document title, category or employee visibility (version check)',
      description: '409 VERSION_CONFLICT when the version is stale.',
      params: documentParams,
      body: updateDocumentSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employees/:id/documents/:docId/archive',
    permission: 'employee:document:manage',
    docs: {
      summary: 'Archive a document (reason required)',
      params: documentParams,
      body: archiveDocumentSchema,
      status: 204,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employees/:id/documents/:docId/download',
    permission: 'employee:document:read',
    docs: {
      summary: 'Download a document',
      description:
        'Streams the file as an attachment (no-store, nosniff). 409 FILE_NOT_AVAILABLE unless the file is CLEAN. Audited as document.downloaded.',
      params: documentParams,
    },
  },

  // The signed-in user's own records: the employee comes from users.employee_id, never a param.
  // An :id or :docId names one of the employee's own rows and is always looked up together with
  // that employee, so another employee's row is 404.
  {
    method: 'GET',
    path: '/api/v1/me/profile',
    permission: 'self:read',
    docs: {
      summary: "The signed-in user's own employee record (404 when none is linked)",
      description:
        'Gov IDs are masked; the employee sees their own salary, birth date and address.',
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/documents',
    permission: 'self:read',
    docs: {
      summary: "The signed-in employee's own employee-visible documents",
      response: listEnvelope,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/me/documents/:docId/download',
    permission: 'self:read',
    docs: {
      summary: "Download one of the signed-in employee's own visible documents",
      description:
        "404 unless the document is the caller's own, employee-visible and not archived.",
      params: ownDocumentParams,
    },
  },

  // Employee imports (all employee:import). Upload stores the file privately (kept 2 years, not
  // scanned: Decision 10) and detects the header; validation always runs as a job (Decision 6).
  {
    method: 'GET',
    path: '/api/v1/employee-imports/template',
    permission: 'employee:import',
    docs: {
      summary: 'Download the employee import template (careview-employee-template.xlsx)',
      description: 'An .xlsx attachment with drop-downs of the live organization codes.',
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employee-imports',
    permission: 'employee:import',
    docs: { summary: 'List import batches', query: listImportsQuerySchema, response: listEnvelope },
  },
  {
    method: 'POST',
    path: '/api/v1/employee-imports',
    permission: 'employee:import',
    docs: {
      summary: 'Upload an employee masterlist (multipart: file)',
      description:
        'multipart/form-data, .xlsx or .csv only (422 FILE_REJECTED otherwise; a non-UTF-8 CSV gets "Save the file as CSV UTF-8"); 413 over the upload limit. Answers 201 { batch, detection, sampleRows, profileApplied }: status MAPPED when a saved profile matches the headers, else PARSED. Audited as import.uploaded with the sha256 only.',
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employee-imports/:id',
    permission: 'employee:import',
    docs: { summary: 'Get an import batch with its stats', params: idParam },
  },
  {
    method: 'PUT',
    path: '/api/v1/employee-imports/:id/mapping',
    permission: 'employee:import',
    docs: {
      summary: 'Set the sheet, header row, column mapping and date format',
      description:
        'From PARSED, MAPPED or VALIDATED (409 INVALID_STATE otherwise); clears staged rows and sets MAPPED. Employee Number must be mapped (400). 409 VERSION_CONFLICT on a stale version.',
      params: idParam,
      body: importMappingSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employee-imports/:id/validate',
    permission: 'employee:import',
    docs: {
      summary: 'Start the validation job',
      description:
        'From MAPPED only (409 INVALID_STATE otherwise). Sets VALIDATING and answers 202 { jobId }; poll GET /jobs/:id, then the batch.',
      params: idParam,
      status: 202,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employee-imports/:id/confirm',
    permission: 'employee:import',
    docs: {
      summary: 'Confirm a validated batch and start the commit job',
      description:
        'From VALIDATED only (409 INVALID_STATE otherwise, including a second confirm); 409 VERSION_CONFLICT on a stale version. mode CREATE_ONLY skips rows of existing employees, UPDATE_ONLY skips new ones. Salary, gov ID and status changes on update rows apply only when their sensitiveGroups entry is ticked (otherwise the row gets SENSITIVE_SKIPPED); ticking any needs a reason of at least 10 characters (400). Sets CONFIRMED, audits import.confirmed and answers 202 { jobId }.',
      params: idParam,
      body: confirmImportSchema,
      status: 202,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employee-imports/:id/rows',
    permission: 'employee:import',
    docs: {
      summary: 'Staged rows with their issues (UPDATE rows carry a diff; gov IDs as last 4 only)',
      params: idParam,
      query: importRowsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/employee-imports/:id/cancel',
    permission: 'employee:import',
    docs: {
      summary: 'Cancel a batch before it is confirmed',
      description:
        '409 INVALID_STATE once confirmed. Staged rows are deleted. Audited as import.cancelled.',
      params: idParam,
      body: cancelImportSchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/employee-imports/:id/error-report',
    permission: 'employee:import',
    docs: {
      summary: 'Download the error report (.xlsx of the INVALID and DUPLICATE rows)',
      description:
        '404 until validation has produced one; 409 FILE_NOT_AVAILABLE if the file is gone. Audited as import.error_report_downloaded.',
      params: idParam,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/import-mapping-profiles',
    permission: 'employee:import',
    docs: { summary: 'List saved column-mapping profiles' },
  },
  {
    method: 'POST',
    path: '/api/v1/import-mapping-profiles',
    permission: 'employee:import',
    docs: {
      summary: "Save a batch's mapping as a named profile",
      description:
        'Copies the mapping, date format and header signature of the batch; a later upload with the same headers is mapped automatically. 409 CONFLICT on a duplicate name.',
      body: createMappingProfileSchema,
      status: 201,
    },
  },
  {
    method: 'PATCH',
    path: '/api/v1/import-mapping-profiles/:id',
    permission: 'employee:import',
    docs: {
      summary: 'Rename a profile or change its mapping (version check)',
      params: idParam,
      body: updateMappingProfileSchema,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/import-mapping-profiles/:id',
    permission: 'employee:import',
    docs: { summary: 'Delete a mapping profile', params: idParam, status: 204 },
  },

  // DTR (biometric time log) imports (Phase 4): upload, mapping, validation job, preview. The
  // commit step is added by Task 9. Static paths are listed (and bound) before `/:id` (F39).
  {
    method: 'GET',
    path: '/api/v1/attendance-imports/template',
    permission: 'attendance:import',
    docs: {
      summary: 'Download a DTR template (format A: raw logs, B: daily summary)',
      description:
        'An .xlsx attachment (careview-dtr-raw-template.xlsx or careview-dtr-daily-template.xlsx) with an Instructions sheet.',
      query: dtrTemplateQuerySchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-imports/mapping-profiles',
    permission: 'attendance:import',
    docs: {
      summary: 'List saved DTR column-mapping profiles (kinds DTR_A and DTR_B only)',
      query: dtrProfilesQuerySchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance-imports/mapping-profiles',
    permission: 'attendance:import',
    docs: {
      summary: "Save a DTR batch's mapping as a named profile of its format",
      description:
        'Copies the mapping, date format and header signature of the batch; a later upload of that format with the same headers is mapped automatically. 409 INVALID_STATE when a required column is unmapped; 409 CONFLICT on a duplicate name.',
      body: createMappingProfileSchema,
      status: 201,
    },
  },
  {
    method: 'DELETE',
    path: '/api/v1/attendance-imports/mapping-profiles/:id',
    permission: 'attendance:import',
    docs: {
      summary: 'Delete a DTR mapping profile (404 for an employee profile)',
      params: idParam,
      status: 204,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-imports',
    permission: 'attendance:import',
    docs: {
      summary: 'List DTR import batches',
      query: listDtrImportsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance-imports',
    permission: 'attendance:import',
    docs: {
      summary: 'Upload a DTR file (multipart: file, format, rangeStart, rangeEnd)',
      description:
        'multipart/form-data: file (.xlsx or UTF-8 .csv; 422 FILE_REJECTED otherwise or when no header is found), format A or B, rangeStart and rangeEnd (YYYY-MM-DD, at most 31 days; 400 otherwise). Answers 201 { batch, detection, sampleRows, profileApplied, duplicateFile }: status MAPPED when a saved profile of the format matches the headers, else PARSED. duplicateFile { batchId, code: DUPLICATE_FILE } names an earlier confirmed batch of the same file (sha256) with an overlapping range; confirming then needs an override reason. Audited as dtr.uploaded with the sha256 only.',
      status: 201,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-imports/:id',
    permission: 'attendance:import',
    docs: {
      summary: 'Get a DTR import batch with its stats and duplicate-file state',
      params: idParam,
    },
  },
  {
    method: 'PUT',
    path: '/api/v1/attendance-imports/:id/mapping',
    permission: 'attendance:import',
    docs: {
      summary: 'Set the sheet, header row, column mapping and date format',
      description:
        "From PARSED, MAPPED or VALIDATED (409 INVALID_STATE otherwise); clears staged rows and sets MAPPED. Only the format's fields, every required one mapped (400). 409 VERSION_CONFLICT on a stale version. Audited as dtr.mapped.",
      params: idParam,
      body: dtrMappingSchema,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance-imports/:id/validate',
    permission: 'attendance:import',
    docs: {
      summary: 'Start the DTR validation job',
      description:
        'From MAPPED only (409 INVALID_STATE otherwise). Sets VALIDATING and answers 202 { jobId }; poll GET /jobs/:id, then the batch. The job audits dtr.validated.',
      params: idParam,
      status: 202,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-imports/:id/rows',
    permission: 'attendance:import',
    docs: {
      summary: 'Staged DTR rows with their issues and normalized logs',
      params: idParam,
      query: importRowsQuerySchema,
      response: listEnvelope,
    },
  },
  {
    method: 'POST',
    path: '/api/v1/attendance-imports/:id/cancel',
    permission: 'attendance:import',
    docs: {
      summary: 'Cancel a DTR batch before it is confirmed',
      description:
        '409 INVALID_STATE once confirmed. Staged rows are deleted. Audited as dtr.cancelled.',
      params: idParam,
      body: cancelImportSchema,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-imports/:id/error-report',
    permission: 'attendance:import',
    docs: {
      summary: 'Download the DTR error report (.xlsx of the INVALID and DUPLICATE rows)',
      description:
        '404 until validation has produced one; 409 FILE_NOT_AVAILABLE if the file is gone. Audited as dtr.error_report.downloaded.',
      params: idParam,
    },
  },
  {
    method: 'GET',
    path: '/api/v1/attendance-imports/:id/preview',
    permission: 'attendance:import',
    docs: {
      summary: 'Calendar strip of a validated batch: complete, incomplete, missing, rest, holiday',
      description:
        "For each employee matched by a VALID, WARNING or DUPLICATE row and each date of the range on which they are active: the attendance engine run in memory on stored logs plus this batch's usable logs, with superseded logs voided and restored ones live (nothing is written). ambiguousDays lists days processing cannot settle (reason NO_ACTIVE_POLICY or SCHEDULE_INVALID) and days with logs that need review or whose log types were inferred. 409 INVALID_STATE unless VALIDATED.",
      params: idParam,
    },
  },

  {
    method: 'POST',
    path: '/api/v1/attendance-imports/:id/confirm',
    permission: 'attendance:import',
    docs: {
      summary: 'Confirm a validated DTR batch and start the commit job',
      description:
        "From VALIDATED only (409 INVALID_STATE otherwise, so a second confirm is 409); 409 VERSION_CONFLICT on a stale version. When the same file (sha256) has been confirmed for an overlapping range, overrideReason is required (409 DUPLICATE_FILE). Answers 202 { jobId }. The job inserts the logs in chunks with ON CONFLICT DO NOTHING (a stored log is skipped as already imported), stores unknown-employee rows' logs without an employee, voids superseded summary logs, declares breaks, re-checks locked dates (rows on a date approved since validation become INVALID PERIOD_LOCKED, the rest commit), links stored logs of a matched number that have no employee yet, sets COMPLETED with stats (row counts as at validation, plus log counts logsInserted, logsAlreadyStored, logsLinked, logsSuperseded, logsRestored), audits dtr.imported and enqueues processing of every active employee over the range.",
      params: idParam,
      body: confirmDtrImportSchema,
      status: 202,
    },
  },

  // Background jobs. `permission: null` on purpose: the creator may read their own job even
  // without `job:read`, so the controller enforces "job:read OR creator" (403 FORBIDDEN otherwise).
  {
    method: 'GET',
    path: '/api/v1/jobs/:id',
    permission: null,
    docs: {
      summary: "Get a background job (job:read or the job's creator)",
      permissionNote: 'job:read or creator',
      params: idParam,
    },
  },

  // Audit.
  {
    method: 'GET',
    path: '/api/v1/audit-logs',
    permission: 'audit:read',
    docs: { summary: 'Search the audit log', query: auditListQuerySchema, response: listEnvelope },
  },
];

export const routeKey = (r: Pick<RouteRef, 'method' | 'path'>): string => `${r.method} ${r.path}`;
