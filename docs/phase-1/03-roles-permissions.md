# C. Role & Permission Matrix — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval**

## 1. Model

- **Permissions** are fine-grained strings: `resource:action[:scope]` — e.g. `employee:read:all`, `employee:read:own`, `payroll_run:approve`.
- **Roles** are named bundles of permissions (`roles` ↔ `role_permissions`). The four launch roles are seeded; HR can create custom roles later.
- **Users** can hold several roles (`user_roles`); effective permissions = union.
- **Scopes** narrow data: `own` (only records linked to the user's employee), `department` (employees in departments the user heads — for the future Department Head role), `all`.
- **Field-level restriction:** sensitive fields (salary, bank account, government IDs, date of birth, home address) are only serialized if the caller has the matching `*:sensitive` permission. Otherwise the API returns them masked (`•••• 1234`) or omits them.
- **Enforcement** is in the API (route middleware + service-level checks + query scoping). The frontend hides buttons purely for UX.

## 2. Matrix

Legend: ✅ full · 👁 read only · 🔒 own records only · ⚠️ sensitive (audited, MFA required) · — none

| Area / permission | HR / Super Admin | Payroll Officer | Bookkeeping | Employee |
|---|:-:|:-:|:-:|:-:|
| **Users & roles** | | | | |
| Create/disable user accounts | ✅⚠️ | — | — | — |
| Assign roles / edit role permissions | ✅⚠️ | — | — | — |
| Reset other users' MFA / sessions | ✅⚠️ | — | — | — |
| **Organization** | | | | |
| Company, branches, departments, positions, cost centers | ✅ | 👁 | 👁 | — |
| **Employees** | | | | |
| Directory (name, dept, position, work contact) | ✅ | 👁 | 👁 | 👁 (basic directory only, if enabled) |
| Full 201 profile | ✅ | 👁 (payroll-relevant fields) | — | 🔒 |
| Create / edit / archive employee | ✅ | — | — | — |
| Government IDs (unmasked) | ✅⚠️ | 👁⚠️ | — | 🔒 (masked except last 4) |
| Salary & compensation | ✅⚠️ | 👁⚠️ | 👁 (in approved payroll only) | 🔒 (own current rate) |
| Bank details | ✅⚠️ | 👁⚠️ | 👁⚠️ (for disbursement) | 🔒 masked |
| Employee documents | ✅ | — | — | 🔒 (docs flagged employee-visible) |
| Employee Excel import | ✅⚠️ | — | — | — |
| Request profile update | — | — | — | 🔒 (HR approves) |
| **Schedules & holidays** | | | | |
| Manage schedules / assignments | ✅ | 👁 | — | 🔒 view own |
| Manage holiday calendar | ✅ | 👁 | — | 👁 |
| Attendance policies | ✅⚠️ | 👁 | — | — |
| **Attendance** | | | | |
| DTR manual entry / Excel import | ✅ | ✅ | — | — |
| View attendance | ✅ | ✅ | — | 🔒 |
| Approve attendance corrections | ✅ | — | — | — |
| Submit attendance correction | — | — | — | 🔒 |
| Mark period attendance approved | ✅ | ✅ | — | — |
| **Leave & overtime** | | | | |
| Configure leave types / entitlements | ✅⚠️ | — | — | — |
| Adjust leave balances (ledger entry) | ✅⚠️ | — | — | — |
| Approve leave / OT | ✅ | — | — | — |
| File leave / OT request | — | — | — | 🔒 |
| **Payroll** | | | | |
| Payroll configuration (frequencies, divisors, rounding) | ✅⚠️ | 👁 | 👁 | — |
| Contribution & tax tables — draft/import | ✅⚠️ | ✅ (draft only) | 👁 | — |
| Contribution & tax tables — **activate** | ✅⚠️ (≠ uploader) | — | — | — |
| Earning/deduction types | ✅⚠️ | 👁 | 👁 | — |
| Create period, run computation | — ¹ | ✅ | — | — |
| Manual payroll adjustment | — ¹ | ✅ (reason required) | — | — |
| Approve sensitive adjustment | ✅⚠️ | — | — | — |
| Submit run for approval | — ¹ | ✅ | — | — |
| **Approve / return payroll run** | ✅⚠️ (≠ preparer) | — | — | — |
| Generate payslips | — | ✅ (after approval) | — | — |
| Release payslips | ✅⚠️ | — | — | — |
| View payslips | ✅ | ✅ | 👁 (approved runs) | 🔒 released only |
| **Loans** | | | | |
| Create / adjust loans | ✅⚠️ | ✅ (HR approves) | 👁 | 🔒 view own |
| **Bookkeeping** | | | | |
| Payroll register, summaries | 👁 | ✅ | ✅ | — |
| Chart-of-accounts mapping | 👁 | — | ✅⚠️ | — |
| Generate / post journal entries | — | — | ✅ | — |
| Record disbursements, reconcile | — | — | ✅⚠️ | — |
| Close period | — | — | ✅ | — |
| **Reports & exports** | | | | |
| HR reports | ✅ | — | — | — |
| Attendance reports | ✅ | ✅ | — | 🔒 |
| Payroll / government reports | ✅ | ✅ | ✅ | — |
| Exports with salary/ID data | ✅⚠️ | ✅⚠️ | ✅⚠️ | — |
| **System** | | | | |
| Company settings, notifications config | ✅ | — | — | — |
| Announcements — publish | ✅ | — | — | 👁 |
| Audit logs | 👁 ✅ | — | — | — |
| Trigger backup / restore | ops only (server admin, outside app) | — | — | — |

¹ HR does not hold "prepare payroll" permissions by default — this is what makes maker–checker real. If a small team needs HR to also prepare, grant it explicitly; the "approver ≠ preparer" rule still applies per run.

## 3. Maker–checker controls

| Action (maker) | Checker | Enforced by |
|---|---|---|
| Payroll run submitted by PO | HR approves; API rejects if approver = submitter | `payroll_approvals` + service check |
| Sensitive manual adjustment (e.g. > configurable ₱ threshold, any change to statutory lines) | HR approval before it is included in a submittable run | `payroll_adjustments.status` |
| Contribution / tax table uploaded | Different HR user activates | `*_table_versions.activated_by ≠ created_by` |
| Salary change via import or edit | Recorded with reason; changes with effective date in a **locked** period are rejected | `salary_history` + period lock check |
| Role / permission change | Audit + notification to all Super Admins; a user cannot grant permissions they do not hold or modify their own roles | `role` service |
| Payslip release | HR only, after `Approved` | state machine |
| Disbursement recording | BK; reconciliation report reviewed by HR or finance head | `payroll_disbursements` |
| Leave balance manual adjustment | Reason required; visible on employee's ledger | `leave_balance_transactions` |

## 4. Privilege-escalation safeguards

1. Users cannot edit their own roles or permissions.
2. A user can only grant permissions they themselves hold (prevents an HR clerk creating a "god" role).
3. At least two active Super Admins required; the last Super Admin cannot be disabled.
4. Every permission change invalidates the affected user's sessions (forces re-login with new claims).
5. Permissions are loaded server-side per request (cached briefly) — JWT carries only `userId` and `sessionId`, never the permission list, so a stolen old token cannot keep revoked rights.
6. Employee-scoped endpoints derive `employeeId` from the session, never from the URL/body (`GET /me/payslips`, not `GET /employees/:id/payslips` for employees).
