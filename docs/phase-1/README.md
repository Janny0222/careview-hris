# Careview HRIS — Phase 1: Architecture & Planning

> Status: **DRAFT — awaiting your approval.** No application code has been written. Prepared 2026-12-07.

## Documents

| | Deliverable | File |
|---|---|---|
| A | Product requirements, MVP, future scope | [01-product-requirements.md](01-product-requirements.md) |
| B | Business workflows (Mermaid) | [02-business-workflows.md](02-business-workflows.md) |
| C | Role & permission matrix, maker–checker | [03-roles-permissions.md](03-roles-permissions.md) |
| D | MongoDB vs PostgreSQL, final stack | [04-technology-evaluation.md](04-technology-evaluation.md) |
| E | System architecture, monorepo, API conventions | [05-system-architecture.md](05-system-architecture.md) |
| F | Database design, ERDs, reproducibility | [06-database-design.md](06-database-design.md) |
| G | Payroll calculation strategy + worked examples | [07-payroll-calculation-strategy.md](07-payroll-calculation-strategy.md) |
| H | Excel import strategy | [08-excel-import-strategy.md](08-excel-import-strategy.md) |
| I | UI/UX design + clickable prototype | [09-ui-ux-design.md](09-ui-ux-design.md) · [prototype/index.html](prototype/index.html) |
| J | Security, privacy, backup & DR | [10-security-privacy.md](10-security-privacy.md) |
| K | Deployment evaluation | [11-deployment-evaluation.md](11-deployment-evaluation.md) |
| L | Company policy questionnaire (for HR/Payroll/Bookkeeping) | [12-company-policy-questionnaire.md](12-company-policy-questionnaire.md) |
| M | Development roadmap | [13-development-roadmap.md](13-development-roadmap.md) |
| N | Final recommendations | this file ↓ |
| + | Analysis of the current Careview payslip (structure, reconciled rules, open questions) | [14-current-payslip-analysis.md](14-current-payslip-analysis.md) |

## N. Final recommendations

### Architecture
**Modular monolith**: one Express API + one worker process (same codebase), PostgreSQL, private file storage, React SPA, all in Docker. The payroll and attendance engines live in `packages/payroll-engine` as **pure, deterministic TypeScript** with Decimal.js — no database, no clock — so every payroll run can be reproduced exactly from its stored input snapshot.

### Database
**PostgreSQL 18 + Sequelize v6** (your stack choice, confirmed by the evaluation). The database itself enforces what matters: exact `NUMERIC` money, foreign keys, no overlapping salary/schedule periods (exclusion constraints), one record per employee per run, balanced journal entries, append-only hash-chained audit log, and locked approved periods. Background jobs use **pg-boss** (Postgres-backed, so there's no Redis to run or back up).

### MVP
One real semi-monthly payroll, end to end: auth + 4 roles + MFA, org + employee 201 + **Excel employee import**, schedules + holidays + **batch DTR import (raw logs & daily summary)** + attendance engine + discrepancy review, basic leave/OT approval, payroll engine with SSS/PhilHealth/Pag-IBIG/withholding tax, maker–checker approval, snapshot payslips (view/download/print), payroll register + journal export, audit log, tested backups. Loans, the 13th-month module, notifications and advanced reports follow right after go-live. About **25 weeks** for one developer, then a parallel run.

### Deployment
**Secure cloud in the Singapore region** (VM with Docker Compose + managed PostgreSQL with point-in-time recovery + private object storage + independent offsite backup), at roughly **₱5k–₱11k/month** for production and staging. The reason is that employees need self-service from their phones. Pick an internal server only if you have IT staff, a server room and an on-premises requirement. No sleeping free tiers for production.

### Decisions that need your approval

**Technical (you):**
1. ✅/✏️ PostgreSQL 18 + Sequelize v6 (instead of MongoDB in the master prompt), plus pg-boss instead of Agenda.
2. ✅/✏️ Project name **Careview HRIS**; keep the tagline "Empowering people. Simplifying work." or replace it?
3. ✅/✏️ Defer Three.js/3D effects and the `packages/ui` package.
4. ✅/✏️ MVP scope as listed. Loans, 13th month and reports come right after go-live unless loans are already being deducted (then a minimal loan deduction ships with payroll).
5. ✅/✏️ Deployment: secure cloud (Singapore) vs internal server.
6. ✅/✏️ RPO ≤ 15 min / RTO ≤ 4 h targets (they drive backup cost).
7. ✅/✏️ HR does **not** get "prepare payroll" permissions by default, which keeps maker–checker real.

**Business (HR / Payroll / Bookkeeping, via the questionnaire):**
1. Daily-rate factor for monthly-paid employees (261 / 313 / 365); this is the single most important payroll policy.
2. Attendance cutoffs and pay dates.
3. Contribution deduction schedule (recommended: **B**, 50/50 with month-end true-up).
4. Grace period, late/undertime rounding, missing-log handling, OT approval rules.
5. Allowance list and tax treatment; leave entitlements and accrual.
6. Who prepares and who approves payroll; who can see salaries.
7. Retention periods; DPO; target go-live and parallel-run cutoffs.
8. Samples: current payroll Excel (2 cutoffs), employee masterlist, biometric export, bank file spec, chart of accounts. Remove names and IDs first.

### Important timing note
It's December 2026, so the 2026 13th-month pay (due Dec 24) and the 2026 year-end tax annualization **must be done the current way**. Plan go-live from a clean cutoff in 2027 and import YTD figures for months before go-live. The system will then handle 2027's 13th month and annualization.

### Before any real salary is paid through the system
- Statutory tables verified against the **official** SSS / PhilHealth / Pag-IBIG / BIR PDFs and activated by a second person.
- ≥ 15 golden payroll cases hand-verified by your payroll officer/accountant.
- ≥ 2 cutoffs of parallel run with zero unexplained differences, signed off by HR, Payroll and Bookkeeping.
- One successful restore drill.

*This plan is not legal or tax advice. Statutory figures were checked on 2026-12-07 against the sources listed in document G §14 and must be re-validated by your payroll professional before use.*
