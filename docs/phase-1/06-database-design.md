# F. Database Design — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval** · PostgreSQL 18 · Sequelize v6 (migrations only)

## 1. Conventions

| Concern | Rule |
|---|---|
| Primary keys | `id UUID` (v7, time-ordered) |
| Human keys | `employee_no TEXT UNIQUE` — text, preserves leading zeros (`'0007'`) |
| Money | `NUMERIC(14,2)` — max ₱999,999,999,999.99 |
| Rates / multipliers / divisors | `NUMERIC(12,6)` |
| Durations | `INTEGER` minutes |
| Timestamps | `TIMESTAMPTZ` (stored UTC, displayed Asia/Manila) |
| Business dates | `DATE` (attendance date, pay date, effective dates) |
| Effective dating | `valid_from DATE NOT NULL, valid_to DATE NULL` (NULL = open-ended), `EXCLUDE USING gist (owner_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)` |
| Audit columns | `created_at, created_by, updated_at, updated_by` on every table |
| Soft delete | `archived_at` on master data only; financial and log tables are insert-only |
| Optimistic concurrency | `version INTEGER` on editable master data (employee, settings) |
| Enums | Postgres `TEXT` + `CHECK` constraint (easier to migrate than native enums) |
| Sensitive fields | Application-level AES-256-GCM encryption (`*_enc BYTEA`) + `*_last4 TEXT` for masked display + `*_hash` (HMAC) for uniqueness/lookup |

## 2. Entity list by domain

### Identity & access
| Table | Key fields | Notes |
|---|---|---|
| `users` | email (unique, citext), password_hash, employee_id (nullable, unique), status, mfa_secret_enc, mfa_enabled, last_login_at, failed_attempts, locked_until | One user ↔ at most one employee |
| `roles` | code (unique), name, is_system | 4 seeded system roles |
| `permissions` | key (unique, e.g. `payroll_run:approve`), description, is_sensitive | Seeded from code |
| `role_permissions` | role_id, permission_id | PK (role_id, permission_id) |
| `user_roles` | user_id, role_id, granted_by, granted_at | PK (user_id, role_id) |
| `sessions` | user_id, refresh_token_hash, family_id, expires_at, revoked_at, ip, user_agent | Refresh rotation + reuse detection |

### Organization
| Table | Key fields | Notes |
|---|---|---|
| `companies` | legal_name, trade_name, tin_enc, sss_employer_no, philhealth_employer_no, pagibig_employer_no, address, logo_file_id, rdo_code | One row now; schema allows more legal entities later |
| `branches` | company_id, code, name, address, region (for minimum wage / local holidays) | |
| `departments` | company_id, code, name, parent_id, head_employee_id | Hierarchy via parent_id |
| `positions` | code, title, department_id (nullable), job_level | |
| `cost_centers` | code, name | |
| `employment_types` | code, name, is_regular | Configurable (Regular, Probationary, Contractual, Part-time, Project-based…) |
| `work_locations` | branch_id, name, address | |

### Employees
| Table | Key fields | Notes |
|---|---|---|
| `employees` | employee_no (unique TEXT), first/middle/last_name, suffix, birth_date, sex*, civil_status*, personal_email, company_email, mobile, address, emergency_contact_name/relationship/phone, company_id, status, date_hired, regularization_date, separation_date, separation_reason, archived_at, version | Current-state snapshot; history lives in history tables. *Only if needed for statutory forms (2316/BIR alphalist) — confirm. |
| `employee_gov_ids` | employee_id (PK), sss_enc/last4/hash, philhealth_*, pagibig_*, tin_* | Separate table → tighter grants and easier to exclude from queries |
| `employee_bank_accounts` | employee_id, bank_code, account_name, account_no_enc/last4, is_primary, valid_from/to | |
| `employment_history` | employee_id, valid_from, valid_to, branch_id, department_id, position_id, cost_center_id, employment_type_id, supervisor_employee_id, work_location_id, change_reason | Effective-dated; no overlaps (exclusion constraint) |
| `employee_status_history` | employee_id, status, valid_from, valid_to, reason | Active, On Leave, Suspended, Resigned, Terminated, Retired, Inactive |
| `salary_history` | employee_id, valid_from, valid_to, salary_type (`MONTHLY`/`DAILY`/`HOURLY`), base_rate NUMERIC(14,2), payroll_group_id, is_minimum_wage_earner, tax_treatment, reason, approved_by | Effective-dated; never updated after use in a locked run |
| `employee_recurring_items` | employee_id, item_type_id, amount, frequency, valid_from, valid_to, approved_by | Fixed allowances / recurring deductions |
| `employee_documents` | employee_id, category, file_id, title, employee_visible, retention_until, uploaded_by | |
| `files` | storage_key, original_name, mime, size_bytes, sha256, scan_status | Private storage pointer for all uploads/outputs |
| `profile_change_requests` | employee_id, payload JSONB, status, reviewed_by, reason | Employee-initiated updates |

### Schedules, holidays, attendance
| Table | Key fields | Notes |
|---|---|---|
| `work_schedules` | code, name, shift_type (`FIXED`/`NIGHT`/`FLEXIBLE`/`ROTATING`/`CUSTOM`), grace_minutes, ot_eligible, nd_eligible, version | Template |
| `work_schedule_days` | schedule_id, weekday (or rotation_day), is_rest_day, start_time, end_time, crosses_midnight, break_minutes, break_paid, expected_minutes, flex_core_start/end | One row per day pattern |
| `schedule_assignments` | target_type (`EMPLOYEE`/`DEPARTMENT`/`BRANCH`), target_id, schedule_id, valid_from, valid_to, priority | Resolution: employee > department > branch |
| `schedule_overrides` | employee_id, date, schedule_day payload or rest-day swap, reason, approved_by | One-off shift swaps |
| `holidays` | date, name, holiday_type (`REGULAR`/`SPECIAL_NON_WORKING`/`SPECIAL_WORKING`/`LOCAL`/`COMPANY`), branch_id (NULL = all), source_reference (e.g. "Proclamation No. …"), approved_by | Unique (date, branch_id, holiday_type) |
| `holiday_pay_rules` | version, valid_from, valid_to, rules JSONB (multipliers per day type × worked/not × rest day × OT × ND), source_reference, activated_by | Effective-dated; see payroll doc |
| `attendance_policies` | version, valid_from, valid_to, grace_minutes, late_rounding, undertime_rounding, duplicate_scan_seconds, min_ot_minutes, ot_requires_approval, missing_log_handling, activated_by | |
| `attendance_import_batches` | format (`A`/`B`/`C`), range_start, range_end, file_id, file_sha256, status, column_mapping JSONB, stats JSONB, imported_by, confirmed_at | Unique (file_sha256, range_start, range_end) unless override reason |
| `raw_attendance_logs` | batch_id, employee_id (nullable if unknown), employee_no_raw TEXT, logged_at TIMESTAMPTZ, log_type (`IN`/`OUT`/NULL), device_id, source_row, raw JSONB | **Insert-only.** Unique (employee_no_raw, logged_at, log_type, device_id) catches re-imports |
| `daily_attendance_records` | employee_id, work_date, shift_snapshot JSONB, first_in, last_out, worked_min, regular_min, late_min, undertime_min, break_min, ot_candidate_min, ot_approved_min, nd_min, rest_day, holiday_id, flags TEXT[], status (`OK`/`PENDING_REVIEW`/`APPROVED`), computed_from JSONB (log ids, policy version), payroll_period_id, locked | Unique (employee_id, work_date). Recomputable until locked |
| `attendance_adjustments` | daily_record_id, field, old_value, new_value, reason, source (`CORRECTION_REQUEST`/`MANUAL`), approved_by | Never edits raw logs |
| `attendance_correction_requests` | employee_id, work_date, current_snapshot JSONB, requested JSONB, reason, file_id, status, reviewed_by | |

### Leave & overtime
| Table | Key fields | Notes |
|---|---|---|
| `leave_types` | code, name, is_paid, is_statutory, requires_document, unit (`DAY`/`HALF_DAY`/`HOUR`), eligibility JSONB, accrual JSONB, carryover JSONB, convertible_to_cash | SIL, VL, SL, Maternity, Paternity, Solo Parent, VAWC, Special Leave for Women, Bereavement, LWOP… |
| `leave_requests` | employee_id, leave_type_id, start_date, end_date, days NUMERIC(6,2), half_day_part, reason, file_id, status, reviewed_by | |
| `leave_balance_transactions` | employee_id, leave_type_id, year, txn_type (`OPENING`/`ACCRUAL`/`USAGE`/`ADJUSTMENT`/`CARRYOVER`/`EXPIRY`/`CONVERSION`), quantity NUMERIC(6,2) signed, source_type, source_id, reason | **Ledger**; balance = SUM. Unique (source_type, source_id, txn_type) prevents double deduction |
| `overtime_requests` | employee_id, work_date, start_at, end_at, minutes, reason, status, reviewed_by | |

### Payroll configuration & statutory
| Table | Key fields | Notes |
|---|---|---|
| `payroll_groups` | code, frequency (`SEMI_MONTHLY`/`MONTHLY`/`WEEKLY`/`BIWEEKLY`), calendar JSONB (cutoff rules, pay-date rules), policy_id | Employees are assigned through salary_history |
| `payroll_policies` | version, valid_from, valid_to, monthly_to_daily_divisor (e.g. 261 / 313 / 365 as factor), hours_per_day, rounding JSONB, contribution_schedule JSONB (which cutoff deducts what), deduction_priority JSONB, min_net_pay_rule, activated_by | **Requires HR approval** |
| `earning_deduction_types` | code, name, kind (`EARNING`/`DEDUCTION`), category, taxable, de_minimis_cap, counts_toward_13th_month, counts_toward_contribution_base, recurring, requires_approval, gl_account_id | Configurable attributes |
| `contribution_table_versions` | agency (`SSS`/`PHILHEALTH`/`PAGIBIG`), valid_from, valid_to, source_reference, source_file_id, status (`DRAFT`/`ACTIVE`/`RETIRED`), created_by, activated_by | Activation by a different user |
| `contribution_table_entries` | version_id, range_from, range_to, msc / base, ee_amount, er_amount, ec_amount, mpf_ee, mpf_er, rate_ee, rate_er, floor, ceiling | Bracket rows (SSS) or rate rows (PhilHealth/Pag-IBIG) |
| `tax_table_versions` | valid_from, valid_to, frequency, source_reference, status, activated_by | BIR RR 11-2018 Annex E (rev. 2023) |
| `tax_table_entries` | version_id, bracket_from, bracket_to, base_tax, rate_over_excess | |

### Payroll processing
| Table | Key fields | Notes |
|---|---|---|
| `payroll_periods` | payroll_group_id, code (e.g. `2027-01-A`), period_start, period_end, attendance_cutoff_start, attendance_cutoff_end, pay_date, status, run_type (`REGULAR`/`ADJUSTMENT`/`THIRTEENTH_MONTH`/`FINAL_PAY`) | Unique (payroll_group_id, period_start, period_end, run_type) |
| `payroll_runs` | period_id, version_no, status, input_snapshot_file_id, input_hash, rule_versions JSONB, computed_by, computed_at, submitted_by, submitted_at, approved_by, approved_at, released_at, totals JSONB, is_current | Unique (period_id, version_no); partial unique (period_id) WHERE is_current |
| `employee_payroll_records` | run_id, employee_id, employment_snapshot JSONB (name, dept, position, rate at time), gross, total_deductions, net, ee_contrib_total, er_contrib_total, tax_withheld, warnings JSONB | Unique (run_id, employee_id) — **no duplicate employee per run** |
| `payroll_lines` | record_id, code, kind (`EARNING`/`DEDUCTION`/`EMPLOYER_CONTRIBUTION`/`INFO`), category, quantity NUMERIC(12,4), unit, rate NUMERIC(12,6), amount NUMERIC(14,2), formula TEXT, source_refs JSONB, taxable, sort_order | The itemized breakdown (replaces separate earnings/deductions tables) |
| `payroll_adjustments` | period_id, employee_id, item_type_id, amount, reason, is_sensitive, status, requested_by, approved_by, applied_run_id | |
| `payroll_approvals` | run_id, action (`SUBMIT`/`APPROVE`/`RETURN`/`RELEASE`), actor_id, reason, at | Append-only |
| `employee_ytd` | employee_id, year, through_period_id, gross_taxable, non_taxable, contributions_ee, tax_withheld, basic_for_13th, thirteenth_paid, other_benefits_paid | Materialized from approved runs; rebuilt by job, used by tax annualization & 13th month |
| `payslips` | record_id, employee_id, run_id, file_id, sha256, version, status (`GENERATED`/`RELEASED`/`SUPERSEDED`), released_at | |
| `payslip_access_logs` | payslip_id, user_id, action (`VIEW`/`DOWNLOAD`/`PRINT`), at, ip | |

### Loans
| Table | Key fields | Notes |
|---|---|---|
| `employee_loans` | employee_id, loan_type (`COMPANY`/`SALARY_ADVANCE`/`SSS`/`PAGIBIG`/`OTHER`), reference_no, principal, interest_total, amortization_amount, frequency, start_period, status, approved_by | |
| `loan_transactions` | loan_id, txn_type (`DISBURSEMENT`/`PAYROLL_DEDUCTION`/`MANUAL_PAYMENT`/`ADJUSTMENT`/`WRITE_OFF`), amount signed, payroll_line_id, posted_at | **Ledger**; balance = SUM. Payroll deductions posted only on run approval; unique (payroll_line_id) |

### Bookkeeping
| Table | Key fields | Notes |
|---|---|---|
| `accounting_accounts` | code, name, type (`ASSET`/`LIABILITY`/`EXPENSE`/…), is_active | Chart of accounts subset for payroll |
| `account_mappings` | mapping_key (e.g. `EXPENSE.BASIC`, `LIABILITY.SSS`), cost_center_id NULL, account_id | Configurable |
| `journal_entries` | source_type (`PAYROLL_RECOGNITION`/`DISBURSEMENT`/`REMITTANCE`), source_id, entry_date, memo, status (`DRAFT`/`POSTED`/`EXPORTED`), posted_by | Unique (source_type, source_id) |
| `journal_lines` | entry_id, account_id, cost_center_id, debit, credit, description | `CHECK (debit >= 0 AND credit >= 0 AND (debit = 0) <> (credit = 0))`; balance enforced by deferred constraint trigger |
| `payroll_disbursements` | run_id, employee_id NULL (batch), method, amount, reference_no, disbursed_at, recorded_by | |
| `statutory_remittances` | agency, period_month, amount, reference_no, paid_at, recorded_by | Reconciles against payables |

### Platform
| Table | Key fields | Notes |
|---|---|---|
| `notifications` | user_id, type, title, body, link, read_at | |
| `announcements` | title, body, audience JSONB, priority, publish_at, expire_at | |
| `announcement_reads` | announcement_id, user_id, read_at | |
| `jobs_progress` | job_id, queue, status, progress, message, result JSONB, created_by | UI progress |
| `system_settings` | key, value JSONB, version | |
| `audit.audit_logs` | id BIGSERIAL, occurred_at, actor_user_id, actor_ip, action, resource_type, resource_id, reason, before JSONB, after JSONB, correlation_id, prev_hash, hash | **Append-only**, hash-chained |

## 3. ERDs (core relationships)

### 3.1 Identity, organization, employees

```mermaid
erDiagram
    USERS ||--o{ USER_ROLES : has
    ROLES ||--o{ USER_ROLES : grants
    ROLES ||--o{ ROLE_PERMISSIONS : bundles
    PERMISSIONS ||--o{ ROLE_PERMISSIONS : in
    USERS ||--o{ SESSIONS : opens
    USERS |o--o| EMPLOYEES : "linked to"

    COMPANIES ||--o{ BRANCHES : has
    COMPANIES ||--o{ DEPARTMENTS : has
    COMPANIES ||--o{ EMPLOYEES : employs
    DEPARTMENTS ||--o{ DEPARTMENTS : parent
    DEPARTMENTS ||--o{ POSITIONS : has

    EMPLOYEES ||--|| EMPLOYEE_GOV_IDS : has
    EMPLOYEES ||--o{ EMPLOYEE_BANK_ACCOUNTS : has
    EMPLOYEES ||--o{ EMPLOYMENT_HISTORY : "effective-dated"
    EMPLOYEES ||--o{ SALARY_HISTORY : "effective-dated"
    EMPLOYEES ||--o{ EMPLOYEE_STATUS_HISTORY : "effective-dated"
    EMPLOYEES ||--o{ EMPLOYEE_RECURRING_ITEMS : has
    EMPLOYEES ||--o{ EMPLOYEE_DOCUMENTS : has
    EMPLOYEE_DOCUMENTS }o--|| FILES : stores
    EMPLOYMENT_HISTORY }o--|| BRANCHES : at
    EMPLOYMENT_HISTORY }o--|| DEPARTMENTS : in
    EMPLOYMENT_HISTORY }o--|| POSITIONS : as
    EMPLOYMENT_HISTORY }o--|| COST_CENTERS : "charged to"
    EMPLOYMENT_HISTORY }o--|| EMPLOYMENT_TYPES : "classified as"
    SALARY_HISTORY }o--|| PAYROLL_GROUPS : "paid in"

    EMPLOYEES {
        uuid id PK
        text employee_no UK
        text last_name
        text first_name
        date date_hired
        text status
        int version
    }
    SALARY_HISTORY {
        uuid id PK
        uuid employee_id FK
        date valid_from
        date valid_to
        text salary_type
        numeric base_rate
        bool is_minimum_wage_earner
    }
```

### 3.2 Attendance, leave, overtime

```mermaid
erDiagram
    WORK_SCHEDULES ||--o{ WORK_SCHEDULE_DAYS : defines
    WORK_SCHEDULES ||--o{ SCHEDULE_ASSIGNMENTS : "assigned via"
    EMPLOYEES ||--o{ SCHEDULE_OVERRIDES : has
    ATTENDANCE_IMPORT_BATCHES ||--o{ RAW_ATTENDANCE_LOGS : contains
    ATTENDANCE_IMPORT_BATCHES }o--|| FILES : from
    EMPLOYEES ||--o{ RAW_ATTENDANCE_LOGS : "matched to"
    EMPLOYEES ||--o{ DAILY_ATTENDANCE_RECORDS : has
    DAILY_ATTENDANCE_RECORDS ||--o{ ATTENDANCE_ADJUSTMENTS : "corrected by"
    EMPLOYEES ||--o{ ATTENDANCE_CORRECTION_REQUESTS : files
    ATTENDANCE_CORRECTION_REQUESTS ||--o| ATTENDANCE_ADJUSTMENTS : produces
    HOLIDAYS |o--o{ DAILY_ATTENDANCE_RECORDS : "applies to"
    LEAVE_TYPES ||--o{ LEAVE_REQUESTS : of
    EMPLOYEES ||--o{ LEAVE_REQUESTS : files
    EMPLOYEES ||--o{ LEAVE_BALANCE_TRANSACTIONS : ledger
    LEAVE_TYPES ||--o{ LEAVE_BALANCE_TRANSACTIONS : for
    EMPLOYEES ||--o{ OVERTIME_REQUESTS : files

    RAW_ATTENDANCE_LOGS {
        uuid id PK
        uuid batch_id FK
        text employee_no_raw
        timestamptz logged_at
        text log_type
        text device_id
    }
    DAILY_ATTENDANCE_RECORDS {
        uuid id PK
        uuid employee_id FK
        date work_date
        int worked_min
        int late_min
        int undertime_min
        int ot_approved_min
        int nd_min
        text_array flags
        bool locked
    }
```

### 3.3 Payroll, statutory, loans, payslips, bookkeeping

```mermaid
erDiagram
    PAYROLL_GROUPS ||--o{ PAYROLL_PERIODS : schedules
    PAYROLL_PERIODS ||--o{ PAYROLL_RUNS : "versions"
    PAYROLL_RUNS ||--o{ EMPLOYEE_PAYROLL_RECORDS : contains
    EMPLOYEES ||--o{ EMPLOYEE_PAYROLL_RECORDS : paid
    EMPLOYEE_PAYROLL_RECORDS ||--o{ PAYROLL_LINES : itemizes
    PAYROLL_RUNS ||--o{ PAYROLL_APPROVALS : "audited by"
    PAYROLL_PERIODS ||--o{ PAYROLL_ADJUSTMENTS : has
    EARNING_DEDUCTION_TYPES ||--o{ PAYROLL_LINES : types
    CONTRIBUTION_TABLE_VERSIONS ||--o{ CONTRIBUTION_TABLE_ENTRIES : has
    TAX_TABLE_VERSIONS ||--o{ TAX_TABLE_ENTRIES : has
    EMPLOYEE_PAYROLL_RECORDS ||--o{ PAYSLIPS : "rendered as"
    PAYSLIPS ||--o{ PAYSLIP_ACCESS_LOGS : "accessed"
    EMPLOYEES ||--o{ EMPLOYEE_LOANS : owes
    EMPLOYEE_LOANS ||--o{ LOAN_TRANSACTIONS : ledger
    PAYROLL_LINES |o--o| LOAN_TRANSACTIONS : "posts on approval"
    PAYROLL_RUNS ||--o{ JOURNAL_ENTRIES : "recognized by"
    JOURNAL_ENTRIES ||--o{ JOURNAL_LINES : has
    ACCOUNTING_ACCOUNTS ||--o{ JOURNAL_LINES : "posted to"
    PAYROLL_RUNS ||--o{ PAYROLL_DISBURSEMENTS : "paid via"
    EMPLOYEES ||--o{ EMPLOYEE_YTD : accumulates

    PAYROLL_RUNS {
        uuid id PK
        uuid period_id FK
        int version_no
        text status
        text input_hash
        jsonb rule_versions
        uuid submitted_by
        uuid approved_by
        bool is_current
    }
    PAYROLL_LINES {
        uuid id PK
        uuid record_id FK
        text code
        text kind
        numeric quantity
        numeric rate
        numeric amount
        text formula
        jsonb source_refs
    }
```

## 4. Key indexes & constraints

| Table | Index / constraint | Purpose |
|---|---|---|
| `employees` | `UNIQUE (employee_no)`; GIN trigram on names | Uniqueness; fast directory search |
| `employee_gov_ids` | `UNIQUE (sss_hash)` etc. (partial, where not null) | Detect same SSS number on two employees |
| `employment_history`, `salary_history`, `employee_status_history`, `schedule_assignments` | `EXCLUDE USING gist (employee_id WITH =, daterange(valid_from, valid_to,'[]') WITH &&)` | No overlapping effective periods |
| `salary_history` | `CHECK (base_rate > 0)` | |
| `raw_attendance_logs` | `UNIQUE (employee_no_raw, logged_at, coalesce(log_type,''), coalesce(device_id,''))`; index (employee_id, logged_at) | Duplicate scan / re-import detection; fast per-employee range scans |
| `daily_attendance_records` | `UNIQUE (employee_id, work_date)`; index (payroll_period_id, status) | One record per day; discrepancy queue |
| `leave_balance_transactions` | `UNIQUE (source_type, source_id, txn_type)`; index (employee_id, leave_type_id, year) | No double deduction; fast balance |
| `payroll_periods` | `UNIQUE (payroll_group_id, period_start, period_end, run_type)` | No duplicate periods |
| `payroll_runs` | `UNIQUE (period_id) WHERE is_current` | One current version |
| `employee_payroll_records` | `UNIQUE (run_id, employee_id)` | No duplicate employee per run |
| `loan_transactions` | `UNIQUE (payroll_line_id) WHERE payroll_line_id IS NOT NULL`; `CHECK` balance ≥ 0 via trigger | No double loan deduction / over-deduction |
| `journal_entries` | `UNIQUE (source_type, source_id)` | One recognition entry per run |
| `journal_lines` | Deferred constraint trigger: Σdebit = Σcredit per entry | Balanced entries enforced by DB |
| `contribution_table_versions` | `EXCLUDE` overlap per agency where status = 'ACTIVE'; `CHECK (activated_by <> created_by)` | One active table per date; maker-checker |
| `audit.audit_logs` | index (resource_type, resource_id), (actor_user_id, occurred_at); `REVOKE UPDATE, DELETE` from app role | Fast lookups; append-only |

**Locking rule:** a trigger on `daily_attendance_records`, `salary_history`, `employee_recurring_items`, and `payroll_lines` rejects INSERT/UPDATE/DELETE that would affect a date inside a period whose run is `APPROVED` or later. This is the database-level backstop to the service-level check.

## 5. Financial data types — why these choices

- `NUMERIC` is exact base-10; `REAL`/`DOUBLE` are never used for money.
- Sequelize returns `DECIMAL` as strings → `new Decimal(str)` at the repository boundary → engine computes in Decimal → `toFixed(2)` back to string → `NUMERIC`. No JavaScript `number` ever holds a peso amount.
- Intermediate precision: engine keeps full precision through a component's formula and rounds **once per line** to centavos using the policy's rounding mode (default `ROUND_HALF_UP`). Totals are sums of rounded lines, so payslip lines always add up exactly to gross/net.

## 6. How payroll stays reproducible after things change

1. **Nothing used by a locked run is ever mutated.** Salary, schedules, policies, contribution and tax tables are all *versioned / effective-dated* — a raise is a new `salary_history` row, a new SSS table is a new `contribution_table_versions` row.
2. **Each run records exactly which versions it used** (`payroll_runs.rule_versions`: policy v3, SSS table id, PhilHealth id, Pag-IBIG id, tax table id, holiday rules v2, attendance policy v4).
3. **Each run stores its full engine input** (attendance metrics, leave, OT, salary rows, recurring items, YTD) as an immutable JSON snapshot in private storage with its SHA-256 in `payroll_runs.input_hash`.
4. **Each employee record stores an employment snapshot** (name, department, position, rate) so payslips and reports show what was true then, not what is true now.
5. **Payslip PDFs are rendered once from the snapshot** and checksummed; reprinting returns the same file.
6. **Verification:** `POST /payroll-runs/:id/verify` re-runs the engine on the stored snapshot with the stored rule versions and compares every line — must be identical. This also runs in CI against golden cases.
7. **Corrections never edit history:** a later **adjustment run** carries the difference (with a reference to the original run), so both the original and the correction remain visible.

## 7. Retention (proposal — confirm with HR/legal)

| Data | Retention | Basis |
|---|---|---|
| Payroll records, payslips, time records | ≥ 3 years from last entry (Labor Code record-keeping) — propose **10 years** to cover BIR assessment periods and SSS claims | Labor Code IRR, NIRC, Data Privacy Act proportionality |
| 201 files of separated employees | Propose 10 years after separation, then archive/purge per policy | Company policy |
| Raw biometric logs | Same as payroll | |
| Audit logs | 10 years | |
| Import source files | 2 years (data already captured in raw tables) | Data minimization |
| Application logs | 90 days | |

> These are proposals, not legal advice — **HR / legal must confirm** before we build the retention job.
