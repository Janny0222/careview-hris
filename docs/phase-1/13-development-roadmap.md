# M. Development Roadmap — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval**
> Each phase ends with a working, deployable app on staging and your approval before the next phase starts. Durations assume one full-time senior developer with AI assistance; adjust for your actual capacity.

## Overview

```mermaid
gantt
    title Careview HRIS — indicative timeline (assumes Phase 2 starts 2027-01-04)
    dateFormat  YYYY-MM-DD
    axisFormat  %b %Y
    section Foundation
    P2 Foundation            :p2, 2027-01-04, 3w
    section HR core
    P3 Employees             :p3, after p2, 3w
    P4 Attendance            :p4, after p3, 4w
    P5 Leave & OT            :p5, after p4, 2w
    section Payroll
    P6 Payroll engine        :p6, after p5, 5w
    P7 Approval & payslips   :p7, after p6, 2w
    P8 Bookkeeping           :p8, after p7, 2w
    section Launch
    P10 Hardening + UAT + parallel run :p10, after p8, 4w
    section Post-MVP
    P9 Loans + 13th month + reports :p9, after p10, 4w
```

**MVP (real payroll) ≈ 25 weeks** after Phase 2 starts. Phase 9 is moved **after** MVP go-live except the parts the MVP needs (see notes). Policy questionnaire answers (sections 1–4) are needed by week 3, sections 7–11 by week 10.

## Phase 2 — Application foundation (3 wks)
| | |
|---|---|
| **Tasks** | pnpm monorepo; apps/web (Vite, Tailwind, shadcn, router, Query); apps/api (Express 5, Zod, Pino, Helmet); packages shared/validation/payroll-engine skeleton; Docker Compose (postgres, api, worker, web, nginx); Sequelize + Umzug migrations; pg-boss; auth (login, refresh rotation, logout, sessions, lockout, TOTP MFA); RBAC tables + seed + `requirePermission`; audit module (hash chain, append-only grants); company settings; app shell UI (sidebar, topbar, command palette stub, theme); CI pipeline; OpenAPI generation; backup script v1 + restore runbook draft |
| **Depends on** | Phase 1 approval |
| **Deliverables** | Running app on staging with 4 demo accounts; CI green |
| **Acceptance** | Login/logout/refresh/MFA work; role-gated routes; route×role authorization test matrix passes; audit entries for auth & role changes; hash-chain verifier passes |
| **Tests** | Auth integration tests, permission matrix test, audit chain unit test |
| **Risks** | Over-building auth → mitigate by using proven libraries (argon2, otplib, jose) |

## Phase 3 — Employee management (3 wks)
| | |
|---|---|
| **Tasks** | Org CRUD (branches, departments, positions, cost centers, employment types); employee 201 (personal, employment, gov IDs encrypted, bank, documents with private storage + ClamAV); effective-dated employment/salary/status history with exclusion constraints; directory (server-side table, search, filters); profile drawer & tabs; **employee Excel import** (template, mapping, validation, preview, modes, error report, job) |
| **Depends on** | P2; questionnaire §1–2; your masterlist columns |
| **Acceptance** | Import 50-row synthetic file with seeded errors → exact expected counts and error report; leading zeros preserved; salary change via import creates history row; employee cannot access another employee's record (test) |
| **Tests** | Import parser unit tests (dates, leading zeros, formula injection), DB constraint tests (overlaps), IDOR tests |
| **Risks** | Messy legacy Excel → mapping profiles + error report |

## Phase 4 — Attendance management (4 wks)
| | |
|---|---|
| **Tasks** | Schedules & assignments (incl. overnight, rotating); holiday calendar + pay-rule versions; attendance policy versions; manual DTR entry; DTR import Formats A & B; raw log storage; attendance engine (pairing, duplicates, overnight, ambiguity → pending review, ND, flags); discrepancy queue; attendance corrections workflow; calendar & history views |
| **Depends on** | P3; **sample biometric export** (questionnaire 3.7) |
| **Acceptance** | Golden attendance cases pass (duplicate scans, missing OUT, overnight, multiple breaks, rest day, holiday, unknown employee); re-importing the same file creates zero new rows; locked-period rows rejected |
| **Tests** | Engine unit tests per scenario; import idempotency integration test |
| **Risks** | **Biometric export format surprises** (highest attendance risk) → get real sample early |

## Phase 5 — Leave & overtime (2 wks)
| | |
|---|---|
| **Tasks** | Leave types config (statutory + company); ledger balances (opening, accrual job, usage, adjustment, carryover, expiry); leave requests & approvals; OT requests & approvals; integration with attendance (leave days, approved OT minutes) |
| **Depends on** | P4; questionnaire §4, §6 |
| **Acceptance** | Approving/cancelling leave never double-deducts (ledger unique keys); balances = sum of ledger; approved OT reflected in daily records |
| **Risks** | Ambiguous accrual rules → configurable rules + HR sign-off |

## Phase 6 — Payroll engine (5 wks)
| | |
|---|---|
| **Tasks** | Payroll groups, policies, earning/deduction types; statutory tables (import, maker-checker activation, seeded **drafts** from verified official PDFs); periods; pure engine (rates, basic, attendance deductions, premiums, ND, allowances, contributions with monthly obligation tracking, tax, loans hook, net, warnings); run job (singleton, snapshot, hash, versioning); breakdown API + UI |
| **Depends on** | P5; **questionnaire §7–9 answered and signed**; your current payroll Excel for 2 cutoffs |
| **Acceptance** | ≥ 15 golden cases hand-verified by your payroll officer/accountant pass to the centavo; `verify run` reproduces identical results; recompute is idempotent; no double contribution across cutoffs (test) |
| **Tests** | Golden tests, property tests (lines sum to totals; net = gross − deductions), concurrency test (two compute clicks → one job) |
| **Risks** | **Unconfirmed policies** (biggest project risk) → Phase 6 doesn't start without signed questionnaire; statutory changes → data-driven tables |

## Phase 7 — Payroll approval & payslips (2 wks)
| | |
|---|---|
| **Tasks** | Review workspace (totals, variance, warnings), submit/approve/return with reasons, preparer≠approver, locking triggers, adjustments workflow, payslip PDF (PDFKit, A4), batch generation job, release (now/scheduled), employee payslip portal (view/download/print), access logs |
| **Depends on** | P6 |
| **Acceptance** | Approver = submitter rejected; approved run immutable (API + DB trigger tests); employee sees only own released payslips; PDF totals equal run totals |

## Phase 8 — Bookkeeping (2 wks)
| | |
|---|---|
| **Tasks** | Payroll register, contribution/tax payable summaries, cost allocation, CoA mapping, recognition journal entry (balanced, DB-enforced), disbursement recording, remittance recording, exports (Excel/CSV/PDF) |
| **Depends on** | P7; questionnaire §11 |
| **Acceptance** | Every approved run produces a balanced entry; totals reconcile to register; bookkeeper cannot modify payroll (test) |

## Phase 10 — MVP hardening & go-live (4 wks)
| | |
|---|---|
| **Tasks** | E2E Playwright journeys (4 roles); security tests (IDOR, privilege escalation, uploads); performance check (full run < 5 min); restore drill; production setup; security checklist; user guides (HR, Payroll, Bookkeeping, Employee); admin training; **parallel payroll ≥ 2 cutoffs** |
| **Acceptance** | Parallel run: zero unexplained differences, signed by HR, Payroll, Bookkeeping; restore drill passed; checklist complete |
| **Risks** | Data migration quality (opening leave balances, YTD figures, loans) → import tools + reconciliation reports |

## Phase 9 — Additional features (post-MVP, 4 wks)
Loans & salary advances ledger UI*, 13th-month module**, announcements & notifications center, HR/attendance/government reports, analytics dashboards, DTR Format C, bank file export.

\* If loans are being deducted at go-live, a **minimal loan deduction** (fixed amortization per cutoff with ledger) ships with Phase 6 instead.
\** 13th-month must be live **before December** of the go-live year and requires **YTD basic pay imported** for months before go-live.

## Cross-phase technical risks

| Risk | Impact | Mitigation |
|---|---|---|
| Policies unanswered / changing | Wrong pay | Questionnaire gate before P6; all policies versioned |
| Statutory rate changes mid-project | Wrong deductions | Data-driven tables, maker-checker activation, source recorded |
| Biometric export inconsistent | Bad attendance | Early sample; mapping profiles; pending-review default |
| Leading zeros / Excel dates | Mismatched employees | Text-only templates, formatted-text reading, tests |
| Floating-point errors | Centavo drift | Decimal.js, NUMERIC, round-per-line, property tests |
| Single developer bus factor | Delays | Docs, runbooks, tests, conventional structure |
| Privacy breach | Legal & trust damage | Security baseline from P2, synthetic data, audits |
| Scope creep (recruitment, performance…) | MVP slips | Post-MVP backlog; change requests go through approval |
