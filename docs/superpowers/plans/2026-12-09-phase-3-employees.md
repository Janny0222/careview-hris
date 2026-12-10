# Phase 3 — Employee Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** HR can maintain org master data and employee 201 records (personal, employment, encrypted gov IDs, bank, documents in quarantined private storage, effective-dated employment/status/salary history), browse a server-side directory with a profile drawer, and bulk-load employees through an Excel import wizard that runs as a pg-boss job. An employee can see only their own record.

**Architecture:** This phase adds four API modules that follow the Phase 2 pattern (routes → controller → service → repository): `organization`, `employees`, `documents` and `employee-imports`. Two integrations sit behind interfaces: `StorageDriver` (local private volume) and `FileScanner` (clamd TCP). Every route goes through `routeRegistry`, so the permission matrix and OpenAPI tests cover it automatically. Import parsing is a pure library (`employee-imports/parse/*`), unit-tested without a DB. The validate and commit steps run on the `employee-import` queue through a new per-job wrapper that fixes the Phase 2 retry bugs. The web app gains org settings pages, the directory with drawer and tabs, and a six-step import wizard.

**Tech Stack:** Phase 2 stack plus `exceljs` (streaming reader and writer), `csv-parse` (sync, strings only), `fflate` (zip inspection), `multer` 2 (memory storage), `@careview/payroll-engine` `money()` for salary parsing, ClamAV (`clamav/clamav` image, clamd on 3310), shadcn `tabs`, `checkbox`, `progress`, `alert-dialog`, `skeleton`.

**Spec:** `docs/phase-1/13-development-roadmap.md` (Phase 3 row: tasks, acceptance and tests are binding), together with `01-product-requirements.md`, `03-roles-permissions.md` (§1–4), `05-system-architecture.md` (§3 modules, §7 jobs, §8 storage), `06-database-design.md` (§1, Organization, Employees, §4, §7), `08-excel-import-strategy.md` (all), `09-ui-ux-design.md` (§3, §5.5, §5.6), `10-security-privacy.md` (§2, §3, §5, §6), `12-company-policy-questionnaire.md` (§1–2), and `docs/superpowers/phase-2-followups.md`.

## Controller decisions

The spec documents conflict with each other, or with the brief, in these places. Each decision is final for Phase 3.

1. **Employee number format.** Doc 08 says `^[A-Za-z0-9-]{1,20}$`; the brief says the only format check is an optional regex. **Decision:** normalize (trim, uppercase per doc 08 §4), then enforce length 1–40 (a DB `CHECK`) and the optional setting `employee.numberPattern` (empty by default). Leading zeros are always kept.
2. **Payroll group** (doc 08 required column, `salary_history.payroll_group_id` in doc 06). `payroll_groups` belongs to Phase 6. **Decision:** Phase 3 has no payroll-group column or template field. Phase 6 adds a nullable FK and a backfill. `tax_treatment` is deferred in the same way.
3. **Deferred doc 06 items:** `sex`/`civil_status` (doc 06 says "confirm"; questionnaire 2.6 is unanswered, so collect nothing extra), `work_locations`, `supervisor_employee_id`, `departments.head_employee_id`, `employee_recurring_items`, `profile_change_requests`, and the EMPLOYEE "basic directory, if enabled".
4. **Maker-checker.** Doc 03 §3 asks only that a salary change via import or edit is "recorded with reason", and that changes in a locked period are rejected. **Decision:** Phase 3 has no second approver. A reason is required for salary, status, gov ID and bank changes and for sensitive import groups. The locked-period check arrives with payroll periods in Phase 6.
5. **No generic `GET /files/:id`** (doc 05 §8). Downloads go through owner-scoped endpoints (employee document, own document, import error report), so each one authorizes against its owner.
6. **Import validation always runs as a job.** Doc 08 §10 validates files under 2,000 rows inline. One code path is simpler, and the UI polls either way.
7. **Bank accounts are not in the import template** (doc 08 §2.1 has none). Bank details are UI-only. The sensitive import groups are `salary`, `govIds` and `status`.
8. **Current status and assignment are derived** from the history row that covers today (Asia/Manila). `employees` has no status, branch or department column, so future-dated changes take effect without a nightly job. This deviates from doc 06's snapshot column.
9. **Import staging rows are encrypted** (`payload_enc`), because they hold gov IDs. Only `employee_no`, status, action and issue codes stay in clear.
10. **ClamAV scans 201 documents only.** Import files are never served back, are parsed without macros, and use only cached formula values.
11. **Effective dating.** A change may start on or after the latest row's `valid_from`. If it starts on the same date, the row is corrected in place (audited before/after). An earlier date returns `409 EFFECTIVE_DATE_CONFLICT`.
12. **Text dates:** ISO `YYYY-MM-DD` is always accepted. `MM/DD/YYYY` or `DD/MM/YYYY` is accepted only when chosen in the mapping. Excel date cells and serials are always accepted. Nothing else is accepted (doc 08 §4).
13. **Retention.** `files.retention_until` is stored (import sources: upload + 2 years; documents: null until HR/legal confirm doc 06 §7). There is no purge job; it is post-MVP per doc 01.
14. **Audit redaction.** Company employer registration numbers are not personal data and are no longer masked. `*Last4` keys are allowed.
15. **Permissions** follow doc 03's `resource:action[:scope]` model. The keys are listed in Task 2.

## Global Constraints

- Never use real employee data anywhere: seeds, fixtures, tests, e2e, screenshots or docs. All names, numbers and IDs are synthetic, generated from fixed lists by a seeded generator.
- Do not hardcode unverified statutory rates. None are needed this phase.
- Never expose credentials. No secrets in the repo, logs, audit rows or API responses. `DEMO_PASSWORD` comes from env.
- Maker-checker: not required by doc 03/06 for Phase 3 employee data (Decision 4). Reasons are required as listed there.
- Audit every create, update, archive and delete in the same transaction as the change, through `auditService.record(entry, { transaction })`.
- Field-encrypt gov IDs (SSS, PhilHealth, Pag-IBIG, TIN) and bank account numbers with `encrypt()`. Store `*_last4`. Add a blind index for uniqueness or lookup, which is needed for gov IDs only: `blindIndex(`${type}:${digits}`)`.
- Postgres dev runs on host port **5434**.
- Migrations are numbered `0010` onward and appended to the static list in `apps/api/src/db/migrations/index.ts`. Every migration is idempotent where it seeds data (`ON CONFLICT DO NOTHING`), because `0002` reads the live `PERMISSIONS` constant on a fresh DB.
- Money is `numeric(14,2)` and travels as a string. It is never held in a JS `number`.
- Every commit ends with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- After every task the app still works and `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` pass. Docker Desktop must be running.

## Review Focus

1. **Numeric employee-number cell.** HR's masterlist has `7` in a General-format cell, so the leading zeros were lost in the source. Expected: never silently stored as `7`. It is padded to `import.employeeNoPadLength` with a `PADDED` warning when that setting is > 0, and otherwise flagged with a `NUMERIC_EMPLOYEE_NO` warning. Test: Task 7 `numeric employee number without pad setting warns`.
2. **Double confirm and a crashed commit retry.** Expected: a second confirm returns `409 INVALID_STATE` and no second job. A commit job that retries after a crash mid-chunk creates no duplicate employee or history rows. Test: Task 9 `commit retry is idempotent`.
3. **CSV encoding.** Excel's "CSV UTF-8" adds a BOM. Plain "CSV" is Windows-1252, so `Peña` arrives as invalid UTF-8. Expected: the BOM is stripped. Non-UTF-8 bytes give `422 FILE_REJECTED` ("Save the file as CSV UTF-8"), never mojibake. Test: Task 7 `csv with BOM parses; cp1252 bytes rejected`.
4. **Backdated or concurrent history change.** HR enters a salary effective date earlier than the current row, or two tabs save at once. Expected: `409 EFFECTIVE_DATE_CONFLICT`, never a 500 from the exclusion violation (`23P01`). Test: Task 4 `backdated change returns 409` and `exclusion violation maps to 409`.
5. **Scanner down.** clamd is unreachable, times out or answers garbage. Expected: the file stays quarantined (`PENDING`, then `ERROR` after the last retry), and download returns `409 FILE_NOT_AVAILABLE`. A file is never `CLEAN` by default. Test: Task 5 `scanner error keeps file quarantined`.

## Prerequisites (human)

- Start Docker Desktop. Run `pnpm db:up` (this now also starts `clamav`; its first start downloads signatures and takes several minutes).
- Windows Defender may quarantine any file that contains the EICAR string. The test builds it at runtime from fragments, so do not paste it as a literal.

---

### Task 1: Phase 2 follow-ups (audit redaction, chain fork defense, job retries, API boss)

**Files:**
- Modify: `apps/api/src/modules/audit/redact.ts`, `apps/api/src/modules/settings/settings.service.ts` (drop the `taxIdLast4` workaround in `auditView`), `apps/api/src/jobs/{queues.ts,progress.ts,boss.ts}`, `apps/api/src/jobs/handlers/{index.ts,system-ping.ts}`, `apps/api/src/server.ts`, `apps/api/src/utils/logger.ts`, `apps/api/src/db/migrations/index.ts`
- Create: `apps/api/src/db/migrations/0010-audit-prev-hash-unique.ts`, `apps/api/src/jobs/run-job.ts`
- Test: `apps/api/src/modules/audit/redact.test.ts`, `apps/api/tests/audit.test.ts`, `apps/api/tests/jobs.test.ts`, `apps/api/tests/server-boot.test.ts`, `apps/api/tests/log-redaction.test.ts`

**Interfaces:**
- Consumes: `failJob`, `completeJob` and `reportProgress` from `jobs/progress.ts`; `createBoss`, `setBoss` and `getBoss` from `jobs/boss.ts`; `createApp` from `app.ts`.
- Produces:
  - `redact(value: unknown): unknown`. Key normalization is `k.toLowerCase().replace(/[_-]/g, '')`.
    - `SENSITIVE_KEYS` (exact, normalized): `password, passwordhash, token, refreshtoken, accesstoken, secret, mfasecret, recoverycodes, totp, sss, sssno, philhealth, philhealthno, pagibig, pagibigno, tin, accountno, bankaccountno, accountnumber, activationtoken, value` (`value` is the reveal endpoint's response).
    - `SENSITIVE_SUFFIXES = ['enc', 'hash', 'secret', 'password', 'token']`.
    - `SAFE_KEYS` overrides suffixes: `filesha256, sha256`.
    - Everything else passes, including `*last4` keys.
  - `runEachJob<T>(jobs: JobWithMetadata<T>[], run: (job: JobWithMetadata<T>) => Promise<unknown>): Promise<JobResult[]>` in `jobs/run-job.ts`.
    - Each job is settled on its own: success → `completeJob`.
    - On error with `job.retryCount < job.retryLimit`: `markRetrying(jobId, err)` (status `QUEUED`, message `Retrying…`).
    - On the last attempt: `failJob`.
    - Returns pg-boss per-job results.
  - `markRetrying(jobId: string, err: unknown): Promise<void>` in `progress.ts`. It logs the error and never sets `FAILED`.
  - `QUEUE_OPTIONS: Record<QueueName, { policy: QueuePolicy; retryLimit: number; retryDelay: number; retryBackoff?: boolean }>` replaces `QUEUE_POLICIES`; `systemPing`: `exclusive`, retryLimit 2, retryDelay 1. `ensureQueues` creates missing queues and calls `updateQueue` on existing ones.
  - `registerHandlers` uses `boss.work(name, { includeMetadata: true, perJobResults: true }, h)`.
  - `bootstrapApi(opts: { env?: Env; port?: number }): Promise<{ server: http.Server; boss: PgBoss; close(): Promise<void> }>` in `server.ts`. It does `createBoss(url)` → `boss.start()` → `ensureQueues` → `setBoss` → `listen`. The module only calls it when run as the entrypoint.
  - Migration 0010: `CREATE UNIQUE INDEX audit_logs_prev_hash_uq ON audit.audit_logs (prev_hash)`.
  - `REDACT_PATHS` adds `*.sss`, `*.philhealth`, `*.pagibig`, `*.tin`, `*.accountNo`, `*.bankAccountNo`, `*.baseRate`.

- [ ] **Step 1: Write the failing tests.**
  - `redact.test.ts`:
    - `redact({setting:'a', routing:'b', meeting:'c', destination:'d', tinLast4:'5678', sssEmployerNo:'03-1'})` is returned unchanged.
    - `redact({sss:'x', sss_no:'x', philhealthNo:'x', pagibig_no:'x', tin:'x', bankAccountNo:'x', account_no:'x', mfa_secret_enc:'x', password:'x', refreshToken:'x'})` has every value equal to `'[REDACTED]'`.
    - Nested arrays are redacted too.
  - `audit.test.ts` `prev_hash fork rejected`: inserting (as the migrator) a second row with an existing `prev_hash` fails with unique violation `23505`.
  - `jobs.test.ts`:
    - `failure is final only on the last retry`: a test queue `test-always-fails` (retryLimit 1, retryDelay 0) is worked with `runEachJob`. After the first attempt the progress row is `QUEUED` with message `Retrying…`. After the second it is `FAILED`. 2 s later it is still `FAILED`.
    - `batch settles each job`: batchSize 3, retryLimit 0, the 2nd job throws. Progress is `[COMPLETED, FAILED, COMPLETED]`, and the pg-boss states are `completed, failed, completed`.
  - `server-boot.test.ts`: `bootstrapApi({ port: 0 })` resolves. Then `getBoss()` does not throw, and `enqueue(QUEUES.systemPing, {}, { createdBy: null })` returns an id. `close()` stops boss and server.
  - `log-redaction.test.ts`: a log line `{ employee: { sss: '3412345678', baseRate: '25000.00' } }` contains neither value.
- [ ] **Step 2:** Run `pnpm --filter @careview/api test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. `systemPing` becomes `(jobs) => runEachJob(jobs, async (job) => { await reportProgress(job.id, 50); return { pong: true }; })`.
- [ ] **Step 4:** Run `pnpm --filter @careview/api test`. Expected: PASS, including the existing audit, settings and jobs tests.
- [ ] **Step 5:** Commit: `fix(api): per-field audit redaction, prev_hash unique, per-job retry settlement, api sets boss`.

### Task 2: Phase 3 permissions, settings and organization master data API

**Files:**
- Modify: `packages/shared/src/{permissions.ts,audit.ts,errors.ts,index.ts}`, `packages/shared/src/permissions.test.ts`, `packages/validation/src/{settings.ts,index.ts}`, `apps/api/src/routes/registry.ts`, `apps/api/src/app.ts`, `apps/api/tests/setup/db.ts` (`KEEP_TABLES` += `employment_types`), `apps/api/tests/permission-matrix.test.ts`
- Create: `packages/shared/src/employees.ts`, `packages/validation/src/org.ts`, `apps/api/src/db/migrations/0011-phase3-permissions-settings.ts`, `0012-organization.ts`, `apps/api/src/modules/organization/{organization.routes.ts,organization.controller.ts,organization.service.ts,organization.repository.ts,index.ts}`
- Test: `apps/api/tests/organization.test.ts`

**Interfaces:**
- Produces:
  - New `PERMISSIONS`, with sensitive flags:
    - `org:read` (false), `org:manage` (true)
    - `employee:read:directory` (false), `employee:read:all` (true), `employee:read:sensitive` (true)
    - `employee:create`, `employee:update`, `employee:archive` (true)
    - `employee:document:read`, `employee:document:manage` (true)
    - `employee:import` (true)
    - `self:read` (false)
  - `DEFAULT_ROLE_PERMISSIONS`:
    - `SUPER_ADMIN`: all.
    - `PAYROLL_OFFICER`: Phase 2 read-only + `org:read`, `employee:read:directory`, `employee:read:all`, `employee:read:sensitive`, `self:read`.
    - `BOOKKEEPER`: Phase 2 read-only + `org:read`, `employee:read:directory`, `self:read`.
    - `EMPLOYEE`: `['self:read']`.
  - New `AUDIT_ACTIONS`:
    - `org.created`, `org.updated`, `org.archived`
    - `employee.created`, `employee.updated`, `employee.archived`, `employee.sensitive_revealed`
    - `employment.changed`, `status.changed`, `salary.created`, `salary.corrected`
    - `gov_ids.changed`, `bank_account.changed`
    - `document.uploaded`, `document.updated`, `document.archived`, `document.downloaded`, `file.scanned`
    - `import.uploaded`, `import.mapped`, `import.validated`, `import.confirmed`, `import.completed`, `import.failed`, `import.cancelled`
    - `mapping_profile.created`, `mapping_profile.updated`, `mapping_profile.deleted`
  - New `ERROR_CODES`: `INVALID_STATE`, `FILE_REJECTED`, `FILE_NOT_AVAILABLE`, `EFFECTIVE_DATE_CONFLICT`.
  - `packages/shared/src/employees.ts`:
    - `ORG_KINDS = ['branches','departments','positions','cost-centers','employment-types']` and `type OrgKind`
    - `EMPLOYEE_STATUSES = ['ACTIVE','ON_LEAVE','SUSPENDED','RESIGNED','TERMINATED','RETIRED','INACTIVE']`
    - `SALARY_TYPES = ['MONTHLY','DAILY','HOURLY']`
    - `DOCUMENT_CATEGORIES = ['CONTRACT','GOVERNMENT_FORM','IDENTIFICATION','CERTIFICATE','PERFORMANCE','OTHER']`
    - `GOV_ID_TYPES = ['sss','philhealth','pagibig','tin']`
  - New settings in `SETTING_VALUE_SCHEMAS`:
    - `employee.numberPattern`: a string ≤ 200 chars. It must compile as `new RegExp('^(?:' + p + ')$', 'u')`; `''` means off.
    - `import.employeeNoPadLength`: int 0–20.
    - Both are seeded by 0011 (`''`, `0`).
  - Migration 0011 inserts the Phase 3 permission rows and role grants, hardcoded in the migration and not read from the live constant, `ON CONFLICT DO NOTHING`.
  - Migration 0012:
    - `CREATE EXTENSION IF NOT EXISTS btree_gist`, `pg_trgm`. Neither is enabled yet; 0001 only has `citext`.
    - Tables (each with audit cols, `archived_at`, `version`, and `code text` that is `UNIQUE` among non-archived rows via a partial unique index on `upper(code)`):
      - `branches` (company_id FK, code, name, address, region)
      - `departments` (company_id FK, code, name, parent_id self-FK)
      - `positions` (code, title, department_id FK null, job_level text null)
      - `cost_centers` (code, name)
      - `employment_types` (code, name, is_regular bool)
    - Seeds employment types REGULAR/Regular/true, PROBATIONARY/Probationary, CONTRACTUAL/Contractual, PROJECT_BASED/Project-based, PART_TIME/Part-time, SEASONAL/Seasonal (the last five false). All are editable.
  - Routes (`org:read` for GET, `org:manage` otherwise):
    - `GET /api/v1/org/:kind` (query `includeArchived`, `q`)
    - `POST /api/v1/org/:kind`
    - `PATCH /api/v1/org/:kind/:id` (`version`)
    - `POST /api/v1/org/:kind/:id/archive` (`{reason, version}`)
    - An unknown `:kind` returns 404.
  - `organizationService.resolveRef(kind, codeOrName: string, t?): Promise<string | null>` (case-insensitive, non-archived) and `listActive(kind)`. Both are exported from `index.ts` for imports and the template.
  - `permission-matrix.test.ts` gets `fillParams(path)`, which replaces `:kind` → `branches` and every `:id`/`:docId` → the target uuid.

- [ ] **Step 1: Write the failing tests.**
  - `permissions.test.ts`: `EMPLOYEE` holds exactly `['self:read']`. `BOOKKEEPER` lacks `employee:read:all`.
  - `organization.test.ts`:
    - Six employment types exist after migrate.
    - Create a branch `MNL` → 201. A second `mnl` → 409 `CONFLICT`. After archiving the first, `MNL` can be created again.
    - A stale `version` on PATCH → 409 `VERSION_CONFLICT`.
    - Archive without a reason → 400.
    - Each mutation writes `org.created`/`org.updated`/`org.archived` with `resourceType` `branch`.
    - `PAYROLL_OFFICER` GET → 200, POST → 403.
    - `GET /org/nope` → 404.
    - Setting `employee.numberPattern` to `'(['` → 400 `VALIDATION_FAILED`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Mount `routes.mount('/api/v1/org', …)` in `createApp`.
- [ ] **Step 4:** Run `pnpm --filter @careview/api test` (matrix and OpenAPI tests included). Expected: PASS.
- [ ] **Step 5:** Commit: `feat(org): phase 3 permissions and organization master data`.

### Task 3: Employee schema with effective-dated history

**Files:**
- Create: `apps/api/src/db/migrations/0013-employees.ts`, `apps/api/src/modules/employees/employees.models.ts`
- Modify: `apps/api/src/db/migrations/index.ts`
- Test: `apps/api/tests/employee-schema.test.ts`

**Interfaces:**
- Produces the tables below. All have audit cols.
  - `employees`:
    - id, `employee_no text NOT NULL UNIQUE CHECK (length(employee_no) BETWEEN 1 AND 40 AND employee_no = upper(btrim(employee_no)))`
    - last_name, first_name (≤ 100), middle_name, suffix, birth_date date null
    - personal_email citext null, company_email citext null UNIQUE
    - mobile text null (E.164), address text null
    - emergency_contact_name, emergency_contact_relationship, emergency_contact_phone
    - company_id FK, date_hired date NOT NULL, regularization_date, separation_date, separation_reason
    - archived_at, version
    - GIN trigram index on `lower(last_name || ' ' || first_name || ' ' || employee_no)`
  - `employee_gov_ids` (employee_id PK/FK):
    - `{sss,philhealth,pagibig,tin}_enc bytea`, `_last4 text`, `_hash text`
    - partial `UNIQUE (x_hash) WHERE x_hash IS NOT NULL` for each
  - `employee_bank_accounts`: id, employee_id, bank_name, account_name, account_no_enc, account_no_last4, is_primary, valid_from, valid_to, plus `EXCLUDE USING gist (employee_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&) WHERE (is_primary)`.
  - `employment_history`: employee_id, valid_from, valid_to, branch_id, department_id, position_id (NOT NULL FKs), cost_center_id null, employment_type_id NOT NULL, change_reason.
  - `employee_status_history`: employee_id, status `CHECK IN EMPLOYEE_STATUSES`, valid_from, valid_to, reason.
  - `salary_history`: employee_id, valid_from, valid_to, salary_type CHECK, `base_rate numeric(14,2) CHECK (base_rate > 0)`, is_minimum_wage_earner bool default false, reason, source text CHECK IN ('MANUAL','IMPORT'), import_batch_id uuid null.
  - Every history table has `CHECK (valid_to IS NULL OR valid_to >= valid_from)`, `EXCLUDE USING gist (employee_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)`, and an index `(employee_id, valid_from)`.
  - Cleanup and FK on `users`: `UPDATE users SET employee_id = NULL WHERE employee_id IS NOT NULL` (no employees exist yet), then `ALTER TABLE users ADD FOREIGN KEY (employee_id) REFERENCES employees(id)`.

- [ ] **Step 1: Write the failing tests** (raw SQL as the app role):
  - `employee_no '0007'` round-trips as `'0007'`. `' 0007'` and `'abc'` violate the check.
  - Salary rows `[2024-01-01, 2024-06-30]` and `[2024-07-01, NULL]` coexist.
  - Inserting `[2024-06-01, NULL]` next to an open row fails with SQLSTATE `23P01`.
  - Two open-ended rows fail with `23P01`.
  - The same overlaps for `employment_history` and `employee_status_history` also give `23P01`.
  - `base_rate = 0` violates the check.
  - Two employees with the same `sss_hash` → `23505`.
  - `users.employee_id` set to a random uuid → `23503`.
  - `migrator.down` to 0012 and back up succeeds.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement the migration and models. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(db): employees, gov ids, bank, effective-dated history with exclusion constraints`.

### Task 4: Employees API (201 CRUD, history, masking, reveal, self profile)

**Files:**
- Create: `packages/validation/src/employees.ts`, `apps/api/src/utils/dates.ts` (`todayInManila(): string`), `apps/api/src/modules/employees/{employees.routes.ts,employees.controller.ts,employees.service.ts,employees.repository.ts,effective-dating.ts,serializers.ts,self.routes.ts,index.ts}`
- Modify: `apps/api/src/routes/registry.ts`, `apps/api/src/app.ts`, `apps/api/src/modules/users/users.service.ts` (an FK violation `23503` on `employeeId` → 422 `VALIDATION_FAILED` "Employee not found")
- Test: `apps/api/tests/employees.test.ts`, `apps/api/src/modules/employees/effective-dating.test.ts`

**Interfaces:**
- Consumes: `encrypt`, `decrypt`, `blindIndex` and `last4` (`utils/crypto.ts`); `auditService.record`; `getAuditContext`; `parseOrThrow`; `escapeLike` (users); `rbacService.getEffectivePermissions`; `organizationService.resolveRef`.
- Produces:
  - Validation schemas:
    - `createEmployeeSchema`: personal fields + `employment {branchId, departmentId, positionId, costCenterId?, employmentTypeId}` + `status` + `salary {salaryType, baseRate: /^\d{1,12}(\.\d{1,2})?$/, isMinimumWageEarner}` + `govIds?` + `dateHired`.
    - `updateEmployeeSchema` (personal fields only, plus `version`).
    - `employmentChangeSchema`, `statusChangeSchema`, `salaryChangeSchema`, each with `validFrom` and `reason` (min 10).
    - `govIdsSchema`, normalized to digits: SSS 10, PhilHealth 12, Pag-IBIG 12, TIN 9–12 (reuse `tinSchema`).
    - `bankAccountSchema` (`accountNo` 6–20 digits).
    - `revealSchema {field: 'sss'|'philhealth'|'pagibig'|'tin'|'bankAccountNo', reason: min 10}`.
    - `listEmployeesQuerySchema {page, pageSize ≤ 100, q?, employeeNo?, branchId?, departmentId?, employmentTypeId?, status?, includeArchived?, sort: 'employeeNo'|'lastName'|'dateHired'}`.
    - `normalizeEmployeeNo(s: string): string` (trim + uppercase).
  - `applyEffectiveChange(table: 'employment_history'|'employee_status_history'|'salary_history', employeeId: string, validFrom: string, values: Record<string, unknown>, t: Transaction): Promise<{ kind: 'inserted'|'corrected'|'unchanged'; before: Row | null; after: Row }>`.
    - It takes `SELECT … FROM employees WHERE id = $1 FOR UPDATE` first, then follows Decision 11.
    - Identical values → `unchanged`.
    - It maps `23P01` to `AppError(409,'EFFECTIVE_DATE_CONFLICT')`.
  - `employeesService` methods: `create`, `get`, `list`, `update`, `archive`, `changeEmployment`, `changeStatus`, `changeSalary`, `setGovIds`, `setBankAccount`, `reveal`, `history`, `salaryHistory`, `getOwnProfile(userId)`. Each mutating method takes `(actorId, …, meta: RequestMeta)` and audits.
  - `toEmployeeDto(row, perms: Set<PermissionKey>)`: gov IDs and bank are `{ last4 }` only. `birthDate`, `address` and `currentSalary` are present only with `employee:read:sensitive`. Plaintext is never in a DTO except the `reveal` response `{ value }`.
  - Current assignment and status come from the history rows covering `todayInManila(): string` (Decision 8).
  - Routes:
    - `GET /employees` (`employee:read:directory`). The list envelope rows are `{id, employeeNo, name, position, branch, department, employmentType, status, dateHired, companyEmail}`.
    - `POST /employees` (`employee:create`)
    - `GET /employees/:id` (`employee:read:all`)
    - `PATCH /employees/:id` (`employee:update`)
    - `POST /employees/:id/archive` (`employee:archive`)
    - `GET /employees/:id/history` (`employee:read:all`). Typed timeline events: `HIRED`, `TRANSFER`, `STATUS`, `SALARY`. Salary events are included only with `employee:read:sensitive`.
    - `POST /employees/:id/employment`, `POST /employees/:id/status`, `POST /employees/:id/salary`, `PUT /employees/:id/gov-ids`, `PUT /employees/:id/bank-account` (all `employee:update`)
    - `GET /employees/:id/salary-history` (`employee:read:sensitive`)
    - `POST /employees/:id/reveal` (`employee:read:sensitive`). Audit `employee.sensitive_revealed` with the field name and reason, never the value.
    - `GET /me/profile` (`self:read`). The employee is derived from `users.employee_id` of the session; it has no id parameter. No link → 404.
  - An employee number that fails `employee.numberPattern` → 400 `VALIDATION_FAILED` `{field:'employeeNo'}`. A duplicate number, company email or gov ID → 409 `CONFLICT` `{field}`.

- [ ] **Step 1: Write the failing tests.**
  - `effective-dating.test.ts` (DB):
    - `appending closes the previous row`: open `2024-01-01`, change `2025-01-01` → first row `valid_to = 2024-12-31`.
    - `same-date change corrects in place`: one row, kind `corrected`.
    - **`backdated change returns 409`**: a change at `2023-06-01` after a `2024-01-01` row → `EFFECTIVE_DATE_CONFLICT`.
    - **`exclusion violation maps to 409`**: two concurrent `applyEffectiveChange` calls on separate transactions with different dates → one succeeds, the other gets 409 (never 500).
    - `identical values are unchanged`: no new row.
  - `employees.test.ts`:
    - `create stores leading zeros`: `employeeNo ' 0007 '` → `'0007'`, and history rows exist (1 employment, 1 status, 1 salary).
    - `gov ids encrypted`: the raw `sss_enc` bytes do not contain `'3412345678'`, and the DTO `govIds.sss` equals `{ last4: '5678' }`.
    - `payroll officer reveals with reason`: 200 `{ value: '3412345678' }`, and the audit row's `after` has no value.
    - `bookkeeper gets 403` on `GET /employees/:id`. `GET /employees` as `BOOKKEEPER` → 200 with no `birthDate` keys.
    - `search`: `q=0007` and `q=villa` both find the employee. Filter `branchId` excludes others. `pageSize=101` → 400.
    - `numberPattern`: with the setting `^\d{4}$`, `'A1'` → 400.
    - `stale version` → 409 `VERSION_CONFLICT`.
    - `salary change requires reason` → 400 without one.
    - `/me/profile`: an employee user linked to an employee gets their own record with masked IDs and `currentSalary`. An unlinked user gets 404.
    - Every mutation above writes the matching audit action. `verifyChain()` is ok at the end.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @careview/api test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(employees): 201 api with effective-dated history, masking and reveal`.

### Task 5: Private file storage, malware scanner and file-scan job

**Files:**
- Create: `apps/api/src/integrations/storage/{storage.ts,local-storage.ts,index.ts}`, `apps/api/src/integrations/scanner/{scanner.ts,clamd-scanner.ts,fake-scanner.ts,index.ts}`, `apps/api/src/utils/file-sniff.ts`, `apps/api/src/modules/files/{files.models.ts,files.service.ts,index.ts}`, `apps/api/src/jobs/handlers/file-scan.ts`, `apps/api/src/db/migrations/0014-files-documents.ts`
- Modify: `apps/api/src/config/env.ts`, `apps/api/.env.example`, `.gitignore` (`apps/api/var/`), `apps/api/src/jobs/{queues.ts,handlers/index.ts}`, `infrastructure/compose/docker-compose.dev.yml`, `infrastructure/compose/docker-compose.prod.yml`, `infrastructure/docker/api.Dockerfile` (creates `/var/lib/careview/files` owned by `node`), `infrastructure/docker/nginx.conf` (`client_max_body_size 11m`)
- Test: `apps/api/src/integrations/storage/local-storage.test.ts`, `apps/api/src/utils/file-sniff.test.ts`, `apps/api/tests/file-scan.test.ts`, `apps/api/tests/clamd.integration.test.ts`

**Interfaces:**
- Produces:
  - `interface StorageDriver { put(key: string, body: Buffer | Readable): Promise<void>; getStream(key: string): Promise<Readable>; delete(key: string): Promise<void>; exists(key: string): Promise<boolean> }`.
  - `createLocalStorage(rootDir: string): StorageDriver`. Keys must match `^[a-z-]+/\d{4}/\d{2}/[0-9a-f-]{36}$`; anything else throws. Writes go to a temp file, then rename.
  - `newStorageKey(prefix: 'documents'|'imports'|'import-reports', now: Date): string`.
  - `storage` is the default from `env.FILE_STORAGE_DIR`.
  - `interface FileScanner { scan(stream: Readable): Promise<{ status: 'CLEAN' } | { status: 'INFECTED'; signature: string }> }`. It throws on transport errors.
  - `createClamdScanner({ host, port, timeoutMs = 30_000 })`: clamd `zINSTREAM\0`, chunks prefixed with a 4-byte big-endian length, a zero-length terminator. It parses `stream: OK` / `stream: <sig> FOUND`; anything else throws.
  - `clamdPing(host, port, timeoutMs = 2000): Promise<boolean>` (`zPING\0` → `PONG`).
  - `createFakeScanner(verdicts?: Map<string, …>)`: infected when the content contains the marker `FAKE-MALWARE`.
  - `sniffFile(buf: Buffer, filename: string): 'pdf'|'png'|'jpeg'|'xlsx'|'csv'|null`:
    - Uses magic bytes: `%PDF-`; `89 50 4E 47 0D 0A 1A 0A`; `FF D8 FF`; zip `50 4B 03 04` holding `xl/workbook.xml`.
    - Macro-enabled content types and `.xls`/`.xlsm` extensions → null.
    - CSV = a `.csv` extension, no NUL bytes, and valid UTF-8 (`new TextDecoder('utf-8', { fatal: true })`).
    - The extension must agree with the sniffed type.
  - Env additions:
    - `FILE_STORAGE_DIR`: default `./var/files` outside production, required in production.
    - `CLAMAV_HOST`: required in production.
    - `CLAMAV_PORT`: default 3310.
    - `UPLOAD_MAX_BYTES`: default 10485760.
    - `IMPORT_MAX_ROWS`: default 50000.
  - Migration 0014:
    - `files`: id, storage_key UNIQUE, original_name, mime, size_bytes bigint, sha256 char(64), `scan_status CHECK IN ('PENDING','CLEAN','INFECTED','ERROR','NOT_REQUIRED')`, scan_signature, scanned_at, retention_until date null, uploaded_by, audit cols.
    - `employee_documents`: id, employee_id FK, category CHECK, file_id FK UNIQUE, title ≤ 200, employee_visible bool default false, retention_until, uploaded_by, archived_at, version, audit cols.
  - `filesService.store(input: { buffer: Buffer; originalName: string; mime: string; prefix; requiresScan: boolean; uploadedBy: string; retentionUntil?: string }, t): Promise<FileRow>`. It computes the sha256 and creates the row `PENDING` (or `NOT_REQUIRED`). When `requiresScan`, it enqueues `QUEUES.fileScan` with `singletonKey: fileId` in `t`.
  - `filesService.openForDownload(fileId): Promise<{ row; stream }>`. A status other than `CLEAN`/`NOT_REQUIRED` → `409 FILE_NOT_AVAILABLE`.
  - `QUEUES.fileScan = 'file-scan'`: `exclusive`, retryLimit 5, retryDelay 60, retryBackoff true.
  - The handler `fileScan(jobs)` runs `runEachJob` and sets `CLEAN` or `INFECTED`. On `INFECTED` it deletes the blob and keeps the row. It audits `file.scanned` `{status, signature}`. A thrown error leaves the file `PENDING`; on the final attempt the status becomes `ERROR`.
  - Scanner selection: `CLAMAV_HOST` set → clamd scanner; otherwise a scanner that always throws "scanner not configured".
  - The handler deps can be injected: `createFileScanHandler({ storage, scanner })`.
  - Compose:
    - Service `clamav`: image `clamav/clamav` pinned to the current stable tag at implementation time. Healthcheck: the image's bundled `clamdcheck.sh`, or `clamdscan --ping 3` if absent.
    - Dev maps `3310:3310`.
    - Prod: not published. The `worker` gets `CLAMAV_HOST=clamav`. Volume `files` is mounted at `/var/lib/careview/files` on `api` and `worker`, and `FILE_STORAGE_DIR` is set to it.

- [ ] **Step 1: Write the failing tests.**
  - `local-storage.test.ts` (tmp dir): a put/getStream round trip; `exists` is false after `delete`; key `../etc/passwd` throws; the key from `newStorageKey('documents', new Date('2026-12-09'))` matches `documents/2026/12/<uuid>`.
  - `file-sniff.test.ts`:
    - A PDF header with name `.pdf` → `'pdf'`.
    - PNG bytes named `.pdf` → null.
    - An `.exe` named `.png` → null.
    - A generated ExcelJS buffer → `'xlsx'`.
    - The same buffer named `.xlsm` → null.
    - `'a,b\n1,2'` named `.csv` → `'csv'`.
    - `Buffer.from([0x50,0x65,0xF1,0x61])` named `.csv` → null.
  - `file-scan.test.ts` (fake scanner, in-test worker):
    - `clean file becomes downloadable`.
    - `infected file is deleted and never downloadable`: the content holds the marker, so the status is `INFECTED`, `exists` is false, and download gives 409.
    - **`scanner error keeps file quarantined`**: a throwing scanner with retryLimit 0 → `ERROR` and download 409. With retries left it stays `PENDING`.
  - `clamd.integration.test.ts`: `const reachable = await clamdPing(host, port)`. Then `it.skipIf(!reachable)`, logging `clamd not reachable at ${host}:${port}; EICAR integration test skipped`. EICAR is built from fragments at runtime → `INFECTED` with a signature containing `Eicar`. A plain text buffer → `CLEAN`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement and add the `multer`, `fflate` and `exceljs` deps. **Step 4:** Run the tests. Expected: PASS. With `pnpm db:up` running and clamav healthy, the integration test runs and passes rather than skipping.
- [ ] **Step 5:** Run `docker compose -f infrastructure/compose/docker-compose.prod.yml config`. Expected: valid. Commit: `feat(files): private storage driver, clamd scanner, quarantine and file-scan job`.

### Task 6: Employee documents API and IDOR suite

**Files:**
- Create: `packages/validation/src/documents.ts`, `apps/api/src/modules/documents/{documents.routes.ts,documents.controller.ts,documents.service.ts,documents.repository.ts,index.ts}`, `apps/api/src/middleware/upload.ts`
- Modify: `apps/api/src/routes/registry.ts`, `apps/api/src/app.ts` (deps `storage?`, `scanner?`), `apps/api/src/modules/employees/self.routes.ts`
- Test: `apps/api/tests/documents.test.ts`, `apps/api/tests/idor.test.ts`

**Interfaces:**
- Consumes: `filesService.store`/`openForDownload` and `sniffFile` (Task 5); `employeesService.get` (Task 4).
- Produces:
  - `singleUpload(field = 'file', maxBytes = env.UPLOAD_MAX_BYTES): RequestHandler`, using multer `memoryStorage`, 1 file. `LIMIT_FILE_SIZE` → 413 `PAYLOAD_TOO_LARGE`.
  - Routes:
    - `GET /employees/:id/documents` (`employee:document:read`)
    - `POST /employees/:id/documents` (`employee:document:manage`). Multipart `file`, `title`, `category`, `employeeVisible`. Only `pdf`/`png`/`jpeg` are allowed, else 422 `FILE_REJECTED`. Returns 201 with `scanStatus: 'PENDING'`.
    - `PATCH /employees/:id/documents/:docId` (`employee:document:manage`, `version`)
    - `POST /employees/:id/documents/:docId/archive` (`employee:document:manage`, `{reason}`)
    - `GET /employees/:id/documents/:docId/download` (`employee:document:read`)
    - `GET /me/documents` and `GET /me/documents/:docId/download` (`self:read`): only the session employee's documents, `employee_visible`, not archived, otherwise 404.
  - Download response: streamed, `Content-Type` from the row, `Content-Disposition: attachment; filename*=UTF-8''<encoded original>`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Audit `document.downloaded`.
  - A document whose `employee_id` ≠ `:id` → 404 (no cross-employee access via a mismatched path).

- [ ] **Step 1: Write the failing tests.**
  - `documents.test.ts`:
    - Upload a PDF → 201 `PENDING`. Download → 409 `FILE_NOT_AVAILABLE`. After the fake scan the download is 200, the body bytes are equal, and the headers are as above.
    - An 11 MB upload → 413.
    - A `.png` holding PDF bytes → 422 `FILE_REJECTED`.
    - Archive → the document disappears from the list, and the audit has `document.archived`.
    - `PAYROLL_OFFICER` list → 403.
  - `idor.test.ts` (roadmap acceptance). Employees A and B each have a linked EMPLOYEE user; B has an employee-visible clean document and a hidden one. As user A:
    - `GET /employees/{B}` → 403.
    - `GET /employees/{B}/history` → 403.
    - `GET /employees/{B}/salary-history` → 403.
    - `GET /employees/{B}/documents` → 403.
    - `GET /employees/{B}/documents/{docB}/download` → 403.
    - `GET /me/documents/{docB}/download` → 404.
    - `GET /me/documents` lists only A's visible docs.
    - `GET /me/profile` returns A.
  - Also: A's own hidden document via `/me/documents/{hidden}/download` → 404. `GET /employees/{A}/documents/{docB}/download` as HR → 404 (path mismatch).
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @careview/api test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(documents): quarantined 201 documents with authorized streaming and idor tests`.

### Task 7: Import parsing library and the synthetic 50-row fixture

**Files:**
- Create: `packages/shared/src/imports.ts`, `apps/api/src/modules/employee-imports/parse/{text.ts,dates.ts,values.ts,headers.ts,read-xlsx.ts,read-csv.ts,escape.ts,error-report.ts,template.ts,index.ts}`, `apps/api/tests/fixtures/generate-employee-import.ts`, `apps/api/tests/fixtures/employee-import-50.xlsx` (generated, committed), `e2e/fixtures/employee-import-e2e.xlsx` (generated, committed)
- Modify: `apps/api/package.json` (adds the `fixtures:import` script and the `csv-parse` and `@careview/payroll-engine` deps)
- Test: `apps/api/src/modules/employee-imports/parse/*.test.ts`

**Interfaces:**
- Produces:
  - `EMPLOYEE_IMPORT_FIELDS: readonly { key: ImportFieldKey; label: string; aliases: string[]; requiredOnCreate: boolean; group: 'core'|'salary'|'govIds'|'status' }[]`. The keys, from doc 08 §2.1 minus payroll group, are:
    - `employeeNo, lastName, firstName, middleName, suffix, birthDate`
    - `branch, department, position, costCenter, employmentType, employmentStatus`
    - `dateHired, effectiveDate, salaryType, salaryRate, salaryEffectiveDate`
    - `companyEmail, personalEmail, mobile`
    - `sss, philhealth, pagibig, tin, minimumWageEarner`
    - Aliases include `Emp No`, `Employee ID`, `ID No.` → `employeeNo`.
  - `IMPORT_ISSUE_CODES`: `REQUIRED, INVALID_FORMAT, INVALID_DATE, AMBIGUOUS_DATE, INVALID_MONEY, INVALID_EMAIL, INVALID_MOBILE, INVALID_GOV_ID, AGE_OUT_OF_RANGE, PATTERN_MISMATCH, FORMULA_NO_VALUE, UNKNOWN_REFERENCE, DUPLICATE_IN_FILE, DUPLICATE_GOV_ID, DUPLICATE_EMAIL, EXISTS, NOT_FOUND, SALARY_EFFECTIVE_DATE_REQUIRED, EFFECTIVE_DATE_CONFLICT, PADDED, NUMERIC_EMPLOYEE_NO, SENSITIVE_SKIPPED`.
  - `IMPORT_MODES = ['CREATE_ONLY','UPDATE_ONLY','UPSERT']`.
  - `IMPORT_BATCH_STATUSES = ['UPLOADED','PARSED','MAPPED','VALIDATING','VALIDATED','CONFIRMED','PROCESSING','COMPLETED','FAILED','CANCELLED']`.
  - `IMPORT_ROW_STATUSES = ['VALID','WARNING','INVALID','DUPLICATE','SKIPPED']`.
  - `normalizeText(s: string): string`: NFC, trim, collapse whitespace.
  - `excelSerialToIsoDate(serial: number, date1904: boolean): string | null`. The 1900 epoch is 1899-12-30. Serial 60 (the fictitious 1900-02-29) and serials < 1 return null. The fractional time is dropped.
  - `parseDateCell(v: CellValue, opts: { date1904: boolean; textFormat: 'ISO'|'MDY'|'DMY' }): { ok: true; date: string } | { ok: false; code: 'INVALID_DATE'|'AMBIGUOUS_DATE' }`. A `Date` is read by its UTC calendar date. A slash date under `ISO` → `AMBIGUOUS_DATE`.
  - `parseMoney(v): { ok: true; value: string } | { ok: false }`: strip `₱`, commas and spaces; `money()`; more than 2 dp → invalid; ≤ 0 → invalid. A number is first passed through `Number(v.toPrecision(15))`.
  - `parseEmployeeNoCell(v, opts: { numFmt?: string; padLength: number }): { value: string; warning?: 'PADDED'|'NUMERIC_EMPLOYEE_NO' }`. Text → normalized. A number with numFmt `/^0+$/` → padded to that length with no warning. Otherwise a number → padded with `PADDED` when padLength > 0, else `NUMERIC_EMPLOYEE_NO`.
  - `parseGovId(type, v): { ok: true; digits: string } | { ok: false }` (strip spaces and dashes; lengths per Task 4).
  - `parseMobile(v): string | null` → `+639XXXXXXXXX` from `09XXXXXXXXX` or `+639XXXXXXXXX`.
  - `cellValue(cell)`: for a formula, the cached `result` or `FORMULA_NO_VALUE`. Rich text is joined.
  - `detectHeader(sheets: { name: string; rows: string[][] }[]): { sheetName: string; headerRow: number; mapping: Partial<Record<ImportFieldKey, number>>; confidence: Record<ImportFieldKey, number> } | null`. It scans the first 20 rows of each sheet and picks the row with the most alias matches (normalized `lowercase, [^a-z0-9] removed`); a tie goes to the first.
  - `headerSignature(headers: string[]): string` (sha256 of normalized headers joined `|`).
  - `readXlsx(buf: Buffer, opts: { maxRows: number; maxUncompressedBytes: 100 * 1024 * 1024 }): AsyncIterable<{ sheetName; rowNo; cells: CellValue[]; numFmts: (string|undefined)[] }>` plus `inspectXlsx(buf): { date1904: boolean; uncompressedBytes: number }` (fflate `unzip` filter reading `originalSize` and `xl/workbook.xml` `date1904`). It uses the ExcelJS `stream.xlsx.WorkbookReader`. Over the limits → `AppError(422,'FILE_REJECTED')`.
  - `readCsv(buf: Buffer, maxRows)`: strips the UTF-8 BOM; fatal UTF-8 decode, else `FILE_REJECTED` "Save the file as CSV UTF-8"; `csv-parse/sync` with `cast: false`.
  - `escapeCell(v: unknown): unknown`: a string starting with `=`, `+`, `-`, `@`, `\t` or `\r` gets a `'` prefix. Other values are returned as is.
  - `buildErrorReport(headers: string[], rows: { rowNo: number; cells: unknown[]; status: string; codes: string[]; messages: string[] }[]): Promise<Buffer>`: original columns + `Row`, `Status`, `Error Codes`, `Messages`, every cell through `escapeCell`.
  - `buildTemplate(lists: Record<'branch'|'department'|'position'|'costCenter'|'employmentType', string[]>): Promise<Buffer>`. It has an `Instructions` sheet, an `Employees` sheet (frozen header, ID-like and date-text columns `numFmt '@'`, list validations pointing at a hidden `Lists` sheet), and no data.
  - Fixture generator (`pnpm --filter @careview/api fixtures:import`, seeded PRNG, synthetic name lists only):
    - Sheet `Notes`, then sheet `Masterlist` with 2 title rows, a blank row, the header on row 4, and 50 data rows:
      - 1–36: new `0001`–`0036`. Rows 1–3 are numeric cells with numFmt `'0000'`. Row 4's Date Hired is an Excel date cell, row 5's is ISO text, row 6's last name is `'  Peña  '`.
      - 37–38: numeric General `37`, `38`.
      - 39–42: updates holding only Employee Number + the changed cells (other cells blank; an empty cell ≠ clear). `0901` rate `26000.00` eff `2027-01-01`. `0902` rate `31500.50` eff `2027-01-16`. `0903` a new mobile. `0904` position `ACC`, Effective Date `2027-01-01`.
      - 43: missing Last Name.
      - 44: department `NOPE`.
      - 45: Date Hired text `13/45/2020`.
      - 46: Salary Rate `12,000.505`.
      - 47: Last Name `=1+2` and no Date Hired.
      - 48: SSS `34-1234567-8` (equal to baseline `0905`).
      - 49–50: both `0049`.
    - It also writes the 5-row e2e fixture (employee numbers `009001`–`009005`, valid, upsert-safe).

- [ ] **Step 1: Write the failing tests.**
  - Dates:
    - `excelSerialToIsoDate(45292,false) === '2024-01-01'`.
    - `excelSerialToIsoDate(43830,true) === '2024-01-01'`.
    - `excelSerialToIsoDate(60,false) === null`.
    - `parseDateCell('2021-03-05',{textFormat:'ISO'})` → `2021-03-05`.
    - `'03/05/2021'` → `AMBIGUOUS_DATE` under ISO, `2021-03-05` under MDY, `2021-05-03` under DMY.
    - `'13/45/2020'` under DMY → `INVALID_DATE`.
    - A workbook written with `date1904 = true` and a date cell 2024-01-01 reads back `2024-01-01` through `readXlsx`.
  - Leading zeros:
    - Text `'0007'` → `'0007'`.
    - Number 7 with numFmt `'0000'` → `'0007'`, no warning.
    - **`numeric employee number without pad setting warns`**: number 7 General, padLength 0 → `{ value:'7', warning:'NUMERIC_EMPLOYEE_NO' }`. With padLength 4 → `{ value:'0007', warning:'PADDED' }`.
    - A CSV cell `0007` → `'0007'`.
  - Formula injection:
    - `escapeCell('=1+2') === "'=1+2"`, and the same for `'+1'`, `'-1'`, `'@x'`, `'\tx'`, `'\rx'`.
    - `escapeCell('Peña') === 'Peña'`, `escapeCell(-5) === -5`.
    - The `buildErrorReport` output reloaded with ExcelJS has cell text `'=1+2` and no formula cells.
  - Values:
    - `parseMoney('₱12,000.50')` → `'12000.50'`. `'12,000.505'` → invalid. `0` → invalid. Number `25000.5` → `'25000.50'`.
    - `normalizeText('  Jose   Peña ') === 'Jose Peña'`.
    - `parseGovId('sss','34-1234567-8')` → `'3412345678'`.
    - `parseMobile('09171234567') === '+639171234567'`.
    - A formula cell with no cached result → `FORMULA_NO_VALUE`.
  - Header: the fixture → `{ sheetName:'Masterlist', headerRow: 4 }`, with `employeeNo` mapped. `'Emp No'` matches `employeeNo`.
  - **`csv with BOM parses; cp1252 bytes rejected`**: a BOM + `Employee Number,Last Name\n0007,Peña` gives a header cell without the BOM. `Buffer.from([...'0007,Pe', 0xF1, ...'a'])` → `FILE_REJECTED`.
  - Limits: a zip whose `originalSize` sum exceeds 100 MiB → `FILE_REJECTED`. `maxRows: 10` on the 50-row fixture → `FILE_REJECTED`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. Run `pnpm --filter @careview/api fixtures:import` and commit the generated files. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(imports): spreadsheet parsing, normalization, escaping and synthetic fixtures`.

### Task 8: Import batches API (upload, detection, mapping profiles, validate job, preview)

**Files:**
- Create: `apps/api/src/db/migrations/0015-employee-imports.ts`, `packages/validation/src/imports.ts`, `apps/api/src/modules/employee-imports/{imports.routes.ts,imports.controller.ts,imports.service.ts,imports.repository.ts,validate-rows.ts,index.ts}`, `apps/api/src/jobs/handlers/employee-import.ts`, `apps/api/tests/setup/import-baseline.ts`
- Modify: `apps/api/src/routes/registry.ts`, `apps/api/src/app.ts`, `apps/api/src/jobs/{queues.ts,handlers/index.ts}`
- Test: `apps/api/tests/employee-import-validate.test.ts`

**Interfaces:**
- Consumes: the parse library (Task 7); `filesService.store` with `requiresScan:false` and retention upload + 2 years (Task 5); `organizationService.resolveRef`; `enqueue`, `reportProgress`, `runEachJob`; `blindIndex`; `encrypt`/`decrypt`.
- Produces:
  - Migration 0015:
    - `employee_import_batches`:
      - id, file_id FK, file_sha256, original_name
      - status CHECK `IMPORT_BATCH_STATUSES`
      - sheet_name, header_row int, headers jsonb, column_mapping jsonb, date_format CHECK IN ('ISO','MDY','DMY') default 'ISO', mapping_profile_id null
      - mode null, sensitive_groups text[] default '{}', reason
      - stats jsonb, error_report_file_id null, validate_job_id, commit_job_id
      - uploaded_by, confirmed_by, confirmed_at, completed_at, version, audit cols
    - `employee_import_rows`: batch_id FK ON DELETE CASCADE, row_no, employee_no text null, `payload_enc bytea` (Decision 9), status CHECK, action CHECK IN ('CREATE','UPDATE','NONE'), issues jsonb `[{code, field?, message}]` (messages never echo gov ID values), entity_id null, committed_at null, `UNIQUE (batch_id, row_no)`.
    - `import_mapping_profiles`: id, name UNIQUE, kind `'EMPLOYEE'`, header_signature, mapping jsonb, date_format, audit cols.
  - `QUEUES.employeeImport = 'employee-import'`: `exclusive`, retryLimit 2, retryDelay 30. The payload is `{ batchId, step: 'validate'|'commit' }` and the singletonKey is `batchId`.
  - `validateBatch(batchId, onProgress): Promise<ImportStats>`, where `ImportStats = { total, valid, warning, invalid, duplicate, new, update }`.
    - It re-reads the file and normalizes every mapped cell.
    - It resolves references.
    - It looks up existing employees by `employee_no` and gov ID hashes, and finds duplicates within the file. Doc 08 §6 has both rows `DUPLICATE`.
    - It checks the age range 15–100 and `employee.numberPattern`.
    - It writes rows in chunks of 500, writes stats, builds the error report (INVALID + DUPLICATE rows) and sets `VALIDATED`.
  - Routes (all `employee:import`):
    - `GET /employee-imports/template`: an xlsx attachment `careview-employee-template.xlsx`.
    - `POST /employee-imports`:
      - Multipart; `xlsx`/`csv` only; ≤ `UPLOAD_MAX_BYTES`.
      - Detects the header. A matching `header_signature` profile is auto-applied (status `MAPPED`); otherwise status `PARSED`.
      - Returns 201 `{ batch, detection, sampleRows: first 3 rows, profileApplied: boolean }`.
      - Audits `import.uploaded` with the sha256 and no contents.
    - `GET /employee-imports` (list) and `GET /employee-imports/:id` (batch + stats).
    - `PUT /employee-imports/:id/mapping` `{sheetName, headerRow, mapping, dateFormat, version}`. Allowed from `PARSED|MAPPED|VALIDATED`; it clears the rows, sets `MAPPED` and audits `import.mapped`. A missing required core field mapping (`employeeNo`) → 400.
    - `POST /employee-imports/:id/validate` → 202 `{ jobId }` from `MAPPED`, setting `VALIDATING`.
    - `GET /employee-imports/:id/rows?status=&page=&pageSize=` returns rows with issues and, for `UPDATE`, a `diff: {field, from, to}[]`. Gov ID diffs show last4 only.
    - `POST /employee-imports/:id/cancel` (before `CONFIRMED`; audits `import.cancelled`).
    - `GET /employee-imports/:id/error-report`: an xlsx stream, 404 until generated.
    - `GET /import-mapping-profiles`, `POST /import-mapping-profiles` `{name, batchId}` (copies the batch mapping and signature), `PATCH /import-mapping-profiles/:id`, `DELETE /import-mapping-profiles/:id`. All audited.
  - An invalid transition → 409 `INVALID_STATE`.
  - `seedImportBaseline(): Promise<{ ids }>` in tests:
    - branches `MNL`, `CEB`; departments `OPS`, `FIN`, `HRD`; positions `CSR`, `ACC`, `HRA`.
    - Employees `0901`–`0905`, each with salary `25000.00` MONTHLY from `2024-01-01`.
    - `0905` with SSS `3412345678`.
    - Setting `import.employeeNoPadLength = 4`.

- [ ] **Step 1: Write the failing tests** (`employee-import-validate.test.ts`, in-test worker, upload of `employee-import-50.xlsx`):
  - Upload → `detection.sheetName === 'Masterlist'`, `headerRow === 4`, status `PARSED`.
  - After `validate` completes:
    - `stats` deep-equals `{ total: 50, valid: 40, warning: 2, invalid: 6, duplicate: 2, new: 38, update: 4 }`.
    - Row 43 has `REQUIRED`, 44 `UNKNOWN_REFERENCE`, 45 `INVALID_DATE`, 46 `INVALID_MONEY`, 47 `REQUIRED`, 48 `DUPLICATE_GOV_ID`, 49–50 `DUPLICATE_IN_FILE`, 37–38 `PADDED`.
    - The row 1 `employee_no` is `'0001'`.
  - Payload encrypted: the raw `payload_enc` contains neither `'3412345678'` nor `'34-1234567-8'`. No `issues` message contains either.
  - The error report downloads with 8 data rows.
  - Profiles: save a profile from the batch, then upload the same file again → `profileApplied: true`, status `MAPPED`.
  - `PUT mapping` with a stale version → 409. `validate` on a `PARSED` batch → 409 `INVALID_STATE`.
  - `PAYROLL_OFFICER` upload → 403.
  - The audit has `import.uploaded`, `import.mapped` and `import.validated`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @careview/api test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(imports): employee import batches with detection, mapping profiles and validation job`.

### Task 9: Import commit (modes, sensitive groups, salary history, acceptance test)

**Files:**
- Create: `apps/api/src/modules/employee-imports/commit-rows.ts`
- Modify: `apps/api/src/modules/employee-imports/{imports.routes.ts,imports.controller.ts,imports.service.ts}`, `apps/api/src/modules/employees/{employees.service.ts,index.ts}`, `apps/api/src/jobs/handlers/employee-import.ts`, `apps/api/src/routes/registry.ts`
- Test: `apps/api/tests/employee-import-commit.test.ts`

**Interfaces:**
- Consumes: `employeesService` internals via `employees/index.ts` (`createFromImport(input, ctx, t)` and `updateFromImport(id, changes, ctx, t)`, added in this task as exported service functions that reuse `applyEffectiveChange`), plus the parse and validate output.
- Produces:
  - `POST /employee-imports/:id/confirm` (`employee:import`) with `{ mode, sensitiveGroups: ('salary'|'govIds'|'status')[], reason?: string (min 10, required when sensitiveGroups is non-empty), acknowledgeWarnings: true, version }` → 202 `{ jobId }`.
    - It runs only from `VALIDATED` under `SELECT … FOR UPDATE`, sets `CONFIRMED` and audits `import.confirmed`.
    - A second confirm → 409 `INVALID_STATE`.
  - `commitBatch(batchId, onProgress): Promise<CommitResult>`, where `CommitResult = { created, updated, unchanged, skipped, failed, salaryChangesApplied }`. `salaryChangesApplied` counts new salary rows on update rows only; creates always get their initial row. It sets `PROCESSING` and processes `VALID|WARNING` rows with `committed_at IS NULL` in chunks of 500, one transaction per chunk. For each row:
    - Mode: `CREATE_ONLY` turns an `UPDATE` row into `SKIPPED` `EXISTS`. `UPDATE_ONLY` turns a `CREATE` row into `SKIPPED` `NOT_FOUND`.
    - Create: employee + gov IDs + employment, status and salary rows with `valid_from = dateHired` (salary `valid_from` = Salary Effective Date ?? dateHired), `source 'IMPORT'`, `import_batch_id`.
    - Update: only non-empty cells (an empty cell does not clear).
      - Personal fields are always applied.
      - Employment changes use `applyEffectiveChange` at Effective Date ?? `todayInManila()`.
      - `salary`, `govIds` and `status` cells apply only when their group is ticked; otherwise the row gets the `SENSITIVE_SKIPPED` warning.
      - A salary rate without Salary Effective Date was already invalid in validation (`SALARY_EFFECTIVE_DATE_REQUIRED`).
    - `EFFECTIVE_DATE_CONFLICT` marks that row failed without aborting the chunk (a savepoint per row).
    - It sets `entity_id` and `committed_at`.
    - Audits per entity: `employee.created`/`employee.updated`/`salary.created`/`employment.changed`, with `correlationId = batchId` and `reason = batch.reason`.
  - At the end it regenerates the error report (invalid, duplicate, skipped and failed rows), sets `COMPLETED` and audits `import.completed` with the counts. A final failure → `FAILED` and `import.failed`.

- [ ] **Step 1: Write the failing tests** (baseline + 50-row fixture, validated first):
  - **Acceptance, upsert with `['salary']` and a reason:**
    - The result deep-equals `{ created: 38, updated: 4, unchanged: 0, skipped: 0, failed: 0, salaryChangesApplied: 2 }`.
    - `0901` has 2 salary rows: the first has `valid_to = 2026-12-31`, the second has `base_rate '26000.00'` from `2027-01-01` with `source 'IMPORT'`.
    - `0902`'s new row is `31500.50` from `2027-01-16`.
    - `0904` has 2 employment rows.
    - `GET /employees?employeeNo=0001` returns `employeeNo '0001'`, and `0002`, `0003`, `0037`, `0038` exist with leading zeros.
    - The error report has exactly 8 data rows, and the row-47 Last Name cell text is `'=1+2`.
  - `upsert without salary group`: the result is `{ created: 38, updated: 2, unchanged: 2, salaryChangesApplied: 0 }`. `0901`/`0902` keep 1 salary row each, and those rows carry `SENSITIVE_SKIPPED`.
  - `create-only`: `{ created: 38, skipped: 4 }`. `update-only`: `{ updated: 4, skipped: 38 }` (fresh baseline each).
  - **`commit retry is idempotent`**: run `commitBatch` twice → the second returns every count 0 (committed rows are skipped by `committed_at`). Employee count, salary rows and history rows are unchanged. Also: crash after chunk 1 (throw from a test hook) → a retry completes with the same final totals.
  - `double confirm`: the second POST → 409 `INVALID_STATE`, and pg-boss holds one commit job for the batch.
  - `sensitive groups require reason` → 400.
  - The audit rows for the batch share `correlation_id = batchId`. `verifyChain()` is ok.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @careview/api test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(imports): chunked idempotent commit with modes, sensitive groups and salary history`.

### Task 10: Web — organization settings and employee-number setting

**Files:**
- Create: `apps/web/src/features/org/{api.ts,OrgPage.tsx,OrgDialogs.tsx,OrgPage.test.tsx}`, shadcn `apps/web/src/components/ui/{tabs,checkbox,progress,alert-dialog,skeleton}.tsx`
- Modify: `apps/web/src/app/router.tsx`, `apps/web/src/lib/nav.ts`, `apps/web/src/lib/nav.test.ts`, `apps/web/src/features/admin/CompanySettingsPage.tsx` (an "Employee number pattern" field and "Import zero-pad length"), `apps/web/src/features/admin/CompanySettingsPage.test.tsx`

**Interfaces:**
- Consumes: `/api/v1/org/:kind` (Task 2), `/api/v1/settings/:key`, `http`, `usePermission`, `PageHeader`, `EmptyState`, `NativeSelect`, `toApiError`.
- Produces:
  - `useOrgList(kind: OrgKind, opts)`, `useCreateOrg(kind)`, `useUpdateOrg(kind)`, `useArchiveOrg(kind)` (Query key `['org', kind, opts]`).
  - Route `/hr/org/:kind` (`org:read`). It has tabs for the five kinds and an Add/Edit dialog (react-hook-form + the zod schemas from `@careview/validation`). Archive uses `alert-dialog` with a reason.
  - Nav:
    - A new group `People` with `Employees` (`/employees`, `employee:read:directory`) and `Import employees` (`/employees/import`, `employee:import`).
    - `Organization` (`/hr/org/branches`, `org:read`) under Administration.
    - Breadcrumbs follow.

- [ ] **Step 1: Write the failing tests.**
  - `nav.test.ts`:
    - Employee-only still returns only Dashboard.
    - `SUPER_ADMIN` returns 8 items: Dashboard, Employees, Import employees, Users, Roles, Company & Settings, Organization, Audit log.
    - `PAYROLL_OFFICER` returns Dashboard, Employees, Company & Settings, Organization.
  - `OrgPage.test.tsx` (MSW):
    - Lists branches from `GET /api/v1/org/branches`.
    - "Add branch" posts `{ code:'MNL', name:'Main' }`.
    - A 409 shows "A branch with this code already exists".
    - Archive sends `{ reason, version }`.
    - As `PAYROLL_OFFICER` there are no Add or Archive buttons.
  - `CompanySettingsPage.test.tsx`: saving pattern `^\d{4}$` sends `PUT /settings/employee.numberPattern`. A 400 shows the server message.
- [ ] **Step 2:** Run `pnpm --filter @careview/web test`. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): organization settings pages and people navigation`.

### Task 11: Web — employee directory, profile drawer, tabs and self profile

**Files:**
- Create: `apps/web/src/features/employees/{api.ts,EmployeesPage.tsx,EmployeeDrawer.tsx,EmployeeFormDialog.tsx,tabs/{OverviewTab,EmploymentTab,CompensationTab,GovIdsTab,DocumentsTab,HistoryTab}.tsx,RevealDialog.tsx,EmployeesPage.test.tsx,EmployeeDrawer.test.tsx}`, `apps/web/src/hooks/useDebounced.ts` (moved from `UsersPage.tsx` and reused there)
- Modify: `apps/web/src/app/router.tsx`, `apps/web/src/features/dashboard/EmployeeHome.tsx` (profile card + "My documents" from `/me/profile` and `/me/documents`)

**Interfaces:**
- Consumes: the Task 4 and Task 6 endpoints.
- Produces:
  - `useEmployees(query: EmployeesQuery)` (`keepPreviousData`; key `['employees', query]`), `useEmployee(id)`, `useEmployeeByNumber(employeeNo)` (`GET /employees?employeeNo=` → the first row), `useEmployeeHistory(id)`, `useSalaryHistory(id)`, `useDocuments(id)`, `useRevealField()`, `useUploadDocument(id)` (`FormData`).
  - Routes:
    - `/employees` (`employee:read:directory`): the table with Emp no. (Geist Mono), Name, Position, Branch, Status (badge) and Hired. There is a FilterBar (search debounced 300 ms; Branch, Department and Status selects fed by `useOrgList`) and server paging with 25 per page.
    - `/employees/:employeeNo` renders the same page with the drawer open (shadcn `Sheet`, 640 px, full-screen under 1280 px). `?tab=` picks the tab, and closing returns to `/employees` with the filters kept.
  - Tabs:
    - Overview, Employment, Compensation (only with `employee:read:sensitive`: the salary history and the masked bank account, set via `employee:update`), Gov't IDs (masked `•••• 1234`; Reveal only with `employee:read:sensitive`, needing a reason ≥ 10 chars), Documents (only with `employee:document:read`; upload/archive with `manage`; the scan status badge shows "Scanning…" and the download link is disabled until `CLEAN`), History (timeline).
    - The drawer header has Edit (`employee:update`) and Archive (`employee:archive`) actions.
  - "Add employee" (`employee:create`) opens `EmployeeFormDialog` with org selects and salary fields. Money is typed as a string and never parsed to a float.
  - BOOKKEEPER: a row click does nothing (no `employee:read:all`); the table is read-only.

- [ ] **Step 1: Write the failing tests** (MSW).
  - `EmployeesPage.test.tsx`:
    - Typing `0007` → a request with `q=0007` once after debounce.
    - The Branch select adds `branchId`.
    - "Next" requests `page=2`.
    - A row shows `0007` exactly (leading zeros).
    - A row click navigates to `/employees/0007`, and the drawer heading shows the name.
    - As `BOOKKEEPER` a row click does not open the drawer.
  - `EmployeeDrawer.test.tsx`:
    - `?tab=compensation` opens Compensation for `PAYROLL_OFFICER`.
    - For a `makeMe(['SUPER_ADMIN'], { permissions: [...] without 'employee:read:sensitive' })` the Compensation tab and the Reveal button are absent.
    - Reveal with a reason of < 10 chars keeps submit disabled. A valid reason posts `{ field:'sss', reason }` and shows the value.
    - A document with `scanStatus:'PENDING'` shows "Scanning…" and no download link.
  - `EmployeeHome`: renders the own employee number and visible documents. A 404 from `/me/profile` shows "Your account is not linked to an employee record yet."
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @careview/web test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): employee directory, profile drawer with tabs, self profile`.

### Task 12: Web — employee import wizard

**Files:**
- Create: `apps/web/src/features/employee-imports/{api.ts,ImportWizardPage.tsx,steps/{UploadStep,MapStep,ValidateStep,ReviewStep,ConfirmStep,ResultsStep}.tsx,ImportWizardPage.test.tsx}`, `apps/web/src/hooks/useJobProgress.ts`
- Modify: `apps/web/src/app/router.tsx`

**Interfaces:**
- Consumes: the Task 8 and Task 9 endpoints and `GET /api/v1/jobs/:id`.
- Produces:
  - `useJobProgress(jobId: string | null): { status, progress, message, result }`. It polls every 1000 ms and stops at `COMPLETED`/`FAILED`.
  - Route `/employees/import` (`employee:import`), plus `/employees/import/:batchId` to resume a batch after a refresh.
  - A numbered stepper (1) Upload ─ (2) Map columns ─ (3) Validate ─ (4) Review ─ (5) Confirm ─ (6) Results:
    - Upload: dropzone accepting `.xlsx,.csv` and a "Download template" link.
    - Map: source column → target field select, with 3 sample values. Auto-detected fields are marked. A date-format select (ISO / MM/DD/YYYY / DD/MM/YYYY). "Save as profile" with a name.
    - Validate: a progress bar in `aria-live="polite"`.
    - Review: count tiles and filter tabs (Errors / Warnings / All) over `rows`, update diffs, and "Download error report".
    - Confirm: mode radio (Create only / Update only / Create + update), sensitive group checkboxes (Salary, Government IDs, Employment status) with a required reason ≥ 10 chars when any is ticked, and a checkbox "I reviewed N warnings".
    - Results: created/updated/skipped/failed counts and the report link.
  - The Import action on `/employees` links here.

- [ ] **Step 1: Write the failing tests** (`ImportWizardPage.test.tsx`, MSW driving the whole flow):
  - The upload posts multipart and shows auto-mapped "Employee Number → Employee no." with samples `0001, 0002, 0003`.
  - Save profile posts `{ name, batchId }`.
  - Validate polls `/jobs/:id` (QUEUED → RUNNING 50 → COMPLETED) and shows "40 valid", "2 warnings", "6 errors", "2 duplicates".
  - Review "Errors" lists row 43 with `REQUIRED`.
  - Confirm with Salary ticked and an empty reason has the button disabled. With a reason it posts `{ mode:'UPSERT', sensitiveGroups:['salary'], reason, acknowledgeWarnings:true, version }`.
  - Results show "38 created", "4 updated", and the report link `href` is `/api/v1/employee-imports/<id>/error-report`.
  - A `FAILED` job shows its message and a "Back to review" button.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run `pnpm --filter @careview/web test`. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(web): six-step employee import wizard with job progress`.

### Task 13: Synthetic demo data, e2e, backup of files, docs

**Files:**
- Modify: `apps/api/src/db/seeders/demo.ts`, `e2e/playwright.config.ts`, `infrastructure/backup/{backup.sh,restore-test.sh}`, `docs/runbooks/restore.md`, `docs/superpowers/phase-2-followups.md`, `apps/api/.env.example`
- Create: `e2e/employees.spec.ts`, `e2e/employee-import.spec.ts`
- Test: `e2e/employees.spec.ts`, `e2e/employee-import.spec.ts`

**Interfaces:**
- Produces:
  - `pnpm db:seed:demo` additionally upserts synthetic org data (branches `BR-A` "Branch A", `BR-B` "Branch B"; departments `OPS`, `FIN`, `HRD`; positions `CSR`, `ACC`, `HRA`). It creates 12 synthetic employees `D0001`–`D0012` from a fixed fictional name list with synthetic gov IDs, and links `employee@demo.careview.test` to `D0001` with one employee-visible PDF document. The seed generates the PDF and marks its file `CLEAN` directly; this is seed-only, and the seed already refuses production. It stays idempotent.
  - The Playwright `webServer` adds the worker: `pnpm --filter @careview/api worker`, `wait: { stdout: /worker started/ }`. If the pinned Playwright lacks `wait`, use a tiny `/healthz` listener in `worker.ts` behind `WORKER_HEALTH_PORT`.
  - `backup.sh` also archives `FILE_STORAGE_DIR` (`tar | age`) to `careview-files-YYYYmmdd-HHMM.tar.age`. `restore-test.sh` checks that the archive lists the expected file count.

- [ ] **Step 1: Write the failing e2e tests.**
  - `employees.spec.ts`:
    - HR opens `/employees`, searches `D0001`, opens the drawer, and sees tabs Overview, Employment, Compensation, Gov't IDs, Documents, History.
    - Payroll sees the Compensation tab and no Edit button.
    - The employee user on `/me` sees `D0001` and the document. Their direct `GET /api/v1/employees/<D0002 id>` returns 403.
  - `employee-import.spec.ts`: HR uploads `e2e/fixtures/employee-import-e2e.xlsx` → mapping auto-detected → Validate shows "5 valid" → Confirm (Create + update) → Results show "Completed". The directory search `009001` shows `009001`. It is rerunnable, because upsert makes a rerun count as updated or unchanged.
- [ ] **Step 2:** Run `pnpm e2e`. Expected: FAIL. **Step 3:** Implement the seed, config and any missing UI hooks. **Step 4:** Run `pnpm e2e`. Expected: PASS (the existing auth spec included).
- [ ] **Step 5:** Run `infrastructure/backup/backup.sh` then `restore-test.sh`. Expected: exit 0. Mark the resolved items in `phase-2-followups.md` (jobs ×3, audit ×2), noting Task 1 as the fix.
- [ ] **Step 6:** Run `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e`. Expected: all green. Commit: `test(e2e): synthetic employee demo data, directory and import journeys`.

---

## Phase 3 acceptance (from spec 13)

- Importing the synthetic 50-row file with seeded errors gives the exact expected counts and error report (Tasks 8–9).
- Leading zeros are preserved (Tasks 7, 9, 11).
- A salary change via import creates a history row (Task 9).
- An employee cannot access another employee's record, documents or history (Task 6 `idor.test.ts`, Task 13 e2e).
- Import parser unit tests (dates, leading zeros, formula injection) pass (Task 7). DB constraint tests (overlaps) pass (Task 3). IDOR tests pass (Task 6).
- `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` are all green.

## Open with HR (non-blocking)

No task is blocked. These answers only change defaults or add fields later:
- Questionnaire 2.2: the employee number format, which sets `employee.numberPattern` and the pad length.
- 2.6: whether `sex`/`civil_status` are needed, which would be a later migration.
- Doc 06 §7: 201 retention, which sets `retention_until`.
- 2.7: the masterlist columns, which can become a saved mapping profile.
