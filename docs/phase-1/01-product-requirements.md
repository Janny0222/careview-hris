# A. Product Requirements — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval** · Last updated 2026-12-07

## 1. Product overview

**Careview HRIS** is an internal, single-company (multi-branch) Human Resource Information System with an automated, auditable Philippine payroll engine. It replaces scattered Excel files, paper 201 files and manual payroll computation with one system of record.

| Item | Value |
|---|---|
| Deployment | Internal company application (not SaaS) |
| Country / currency / TZ | Philippines · PHP (₱) · Asia/Manila |
| Users at launch | HR / Super Admin, Payroll Officer, Bookkeeping Officer, Employee |
| Tagline (placeholder) | *Empowering people. Simplifying work.* — carried over from the master prompt; confirm or replace |

The hard rule for the whole product: **every peso on a payslip must be traceable** to a rate, a quantity, a rule version and a person who approved it.

## 2. Business objectives and how we will measure them

| # | Objective | Success measure (proposed — confirm targets with HR) |
|---|---|---|
| O1 | Centralize employee information | 100% of active employees have a complete digital 201 record; zero payroll runs that depend on an outside spreadsheet |
| O2 | Automate attendance processing | DTR for a full cutoff imported and processed in < 15 min; every discrepancy listed, none silently dropped |
| O3 | Automate payroll computation | A semi-monthly run for all employees computes in < 5 min once attendance is approved |
| O4 | Minimize payroll errors | Parallel run vs the current manual payroll for ≥ 2 cutoffs with **zero unexplained differences** before go-live |
| O5 | Employee self-service | Employees get payslips, leave balances and attendance without asking HR; HR "payslip/leave balance" requests drop to near zero |
| O6 | Statutory compliance | SSS/PhilHealth/Pag-IBIG/BIR amounts match official tables for the effective date; every table version has a recorded source |
| O7 | Bookkeeping support | Balanced payroll journal entry (debits = credits) generated for every approved run |
| O8 | Auditability & privacy | Every sensitive action audit-logged; no employee can read another employee's confidential data (verified by automated tests) |

## 3. Target users

| Role | Who | Primary jobs-to-be-done | Device |
|---|---|---|---|
| **HR / Super Admin** | HR head / HR staff | Maintain employee records, org structure, policies, schedules, leave; **approve payroll**; manage users and roles | Desktop |
| **Payroll Officer** | Payroll staff | Import DTR, resolve attendance issues, run payroll, review breakdowns, **submit for approval**, generate payslips | Desktop |
| **Bookkeeping Officer** | Accounting staff | View approved payroll, produce journal entries, record disbursements, reconcile, export | Desktop |
| **Employee** | All staff | See payslips, attendance, schedule, leave balance; file leave / OT / attendance corrections | Mobile-first |
| *Department Head* (future role) | Supervisors | First-level approval of leave/OT for their team | Mobile/desktop |

The permission model supports custom roles and multiple roles per user from day one, so adding "Department Head" later is configuration, not a rewrite.

## 4. Core features (full product)

1. **Authentication & RBAC** — granular permissions, multi-role users, backend-enforced, MFA for privileged users.
2. **Organization** — company profile, branches, departments, positions, cost centers, reporting lines, work locations. Schema supports multiple legal entities later.
3. **Employee 201 file** — personal, employment, government IDs (encrypted), payroll info, documents (private storage), full effective-dated history (salary, position, department, status).
4. **Batch employee import (Excel/CSV)** — template, column mapping, row validation, preview, three import modes, error report, idempotent batches.
5. **Schedules & shifts** — fixed, night, flexible, rotating, overnight; effective-dated assignments per employee/department/branch/date range.
6. **DTR management** — manual entry, single and batch Excel import (raw biometric logs, daily summary, one-sheet-per-employee), raw logs preserved, processed daily records, discrepancy queue.
7. **Attendance processing engine** — computes worked/regular/late/undertime/OT/ND/rest-day/holiday minutes from schedule + logs + leave + OT + holidays + policy.
8. **Holiday calendar** — regular, special non-working, special working, local (branch), company; source proclamation recorded.
9. **Leave management** — configurable leave types incl. statutory leaves; ledger-based balances; requests and approvals.
10. **Overtime management** — requests, approvals, matched against actual attendance; unapproved OT flagged.
11. **Payroll configuration** — frequencies, cutoffs vs pay dates, divisors, rounding, deduction schedules.
12. **Compensation** — monthly/daily/hourly, earning & deduction types with tax/statutory attributes, effective-dated.
13. **Payroll engine** — pure, deterministic, decimal-precise; itemized breakdown per line.
14. **Government contributions** — versioned SSS, PhilHealth, Pag-IBIG tables with effective dates and sources, approval before activation.
15. **Withholding tax** — versioned BIR tables, MWE treatment, YTD tracking, year-end annualization.
16. **13th-month pay** — statutory computation with breakdown, pro-rating, tax treatment.
17. **Loans & salary advances** — ledger-based balances, scheduled deductions, no over-deduction.
18. **Payroll periods & runs** — state machine, maker-checker, locking, versioning, adjustment runs.
19. **Payslips** — snapshot-based, PDF/print, controlled release, access-logged.
20. **Bookkeeping** — payroll register, cost allocations, chart-of-accounts mapping, balanced journal entries, disbursements, reconciliation, exports.
21. **Employee self-service portal** — mobile-first.
22. **Reports & analytics** — HR, attendance, payroll, government, bookkeeping; Excel/CSV/PDF.
23. **Notifications & announcements** — in-app; email optional and never carrying salary detail.
24. **Audit log** — append-only, hash-chained, restricted access.
25. **Backup & recovery** — automated, encrypted, offsite, restore-tested.

## 5. MVP scope (first release used for real payroll)

The MVP is everything needed to **run one real semi-monthly payroll end-to-end** and let employees see their payslips.

| Area | In MVP |
|---|---|
| Access | Login, 4 roles, backend RBAC, audit log, MFA for HR/Payroll/Bookkeeping |
| Org | Company profile, branches, departments, positions, cost centers |
| Employees | Masterlist, 201 file (no document versioning yet), salary history, **Excel batch import** |
| Attendance | Schedules + assignments, holiday calendar, manual DTR, **batch DTR import (Formats A & B)**, attendance engine, discrepancy review |
| Leave / OT | Leave types + ledger balances + request/approve; OT request/approve |
| Payroll | Periods, runs, engine (basic, attendance deductions, OT/holiday/rest-day/ND premiums, allowances, SSS/PhilHealth/Pag-IBIG, withholding tax), breakdown, warnings, maker-checker approval, locking |
| Payslips | Generation from snapshot, release, employee view/download/print |
| Bookkeeping | Payroll register, contribution & tax payable summaries, journal entry export (CSV/Excel) |
| Ops | Automated encrypted backups + one documented restore test |

**Explicitly after MVP (Phase 9+):** DTR Format C (sheet-per-employee), loans & salary advances ledger, 13th-month module*, disbursement reconciliation, announcements, advanced reports, bank file export, document retention automation.

> \* **Decision for you:** today is December 2026 — the 13th-month pay deadline is **December 24**. If you need the system to compute 13th-month for 2026, it cannot realistically be ready; plan to compute 2026's manually and have the module ready for 2027. If the MVP goes live mid-2027, the 13th-month module must be in before December 2027 and needs year-to-date basic pay — which means **importing historical 2027 payroll totals** for the months before go-live.

## 6. Future enhancements (post-MVP, roughly in priority order)

1. Department Head role with first-level leave/OT approval
2. Bank payroll file export (bank-specific format)
3. BIR Form 2316 generation and alphalist export; SSS R3 / PhilHealth RF-1 / Pag-IBIG MCRF remittance files (formats validated against official specs first)
4. Direct biometric device integration (pull logs via device SDK/API instead of Excel)
5. Final pay / clearance workflow
6. Employee document expiry reminders and retention automation
7. Accounting system integration (export → approved push)
8. Recruitment/ATS, performance, training, assets
9. Native mobile app (the responsive web portal comes first)
10. GPS/geo-fenced or facial-recognition attendance (requires a separate privacy impact assessment)

## 7. Out of scope

- Multi-tenant SaaS
- Replacing the general ledger / full accounting system
- Automatic bank transfers
- AI assistant over employee data
- Any use of real employee data in demos, screenshots, public repos or AI prompts
