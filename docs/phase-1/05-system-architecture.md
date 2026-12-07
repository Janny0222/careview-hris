# E. System Architecture — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval**

## 1. Shape: modular monolith

One deployable API process + one worker process (same codebase, different entrypoint) + one PostgreSQL database + private file storage. Modules talk to each other through **exported service interfaces**, never by reaching into each other's tables. This gives clean boundaries now and the option to extract a module later without a rewrite — with none of the operational cost of microservices, which a single-company HRIS does not need.

```mermaid
flowchart LR
    subgraph Clients
        B1[HR / Payroll / Bookkeeping<br/>desktop browser]
        B2[Employee<br/>mobile browser]
    end

    subgraph Edge
        NX[Nginx<br/>TLS · static SPA · reverse proxy<br/>rate limit · security headers]
    end

    subgraph App["Application (Docker)"]
        WEB[apps/web<br/>React SPA static build]
        API[apps/api<br/>Express REST /api/v1<br/>auth · RBAC · validation]
        WK[apps/api worker entrypoint<br/>pg-boss consumers]
        ENG[[packages/payroll-engine<br/>pure TS · Decimal.js · no I/O]]
    end

    subgraph Data
        PG[(PostgreSQL 18<br/>business data · pg-boss jobs ·<br/>audit log · sessions)]
        FS[(Private file storage<br/>volume or S3-compatible<br/>201 docs · imports · payslip PDFs)]
    end

    subgraph Ops
        BK[Backup job<br/>pg_dump/WAL + file sync<br/>encrypted → offsite]
        MON[Monitoring<br/>health checks · logs · alerts]
    end

    B1 & B2 -->|HTTPS| NX
    NX --> WEB
    NX -->|/api| API
    API --> PG
    API --> FS
    API -->|enqueue in same txn| PG
    WK -->|fetch jobs| PG
    WK --> FS
    API -.uses.-> ENG
    WK -.uses.-> ENG
    PG --> BK
    FS --> BK
    API & WK --> MON
```

## 2. Frontend architecture (`apps/web`)

```
apps/web/src/
  app/            router, providers (QueryClient, theme), role-gated route trees
  layouts/        AppShell (sidebar, topbar, breadcrumbs, command palette), EmployeeShell (mobile bottom nav), AuthLayout
  features/       one folder per domain: employees/, attendance/, payroll/, payslips/, bookkeeping/, leaves/ …
    <feature>/    api.ts (TanStack Query hooks) · components/ · pages/ · schemas.ts (re-export from packages/validation)
  components/     shared app components (DataTable, StatTile, StatusBadge, MoneyCell, ImportWizard, ConfirmWithReason)
  components/ui/  shadcn/ui generated primitives
  hooks/          useCurrentUser, usePermission, useJobProgress (SSE/polling)
  services/       axios instance (cookie auth, CSRF header, 401 → refresh → retry once)
  stores/         Zustand: UI state only (sidebar collapsed, theme, wizard step)
  lib/            money formatting (from string, never Number), date helpers (Asia/Manila)
  types/
```

Principles: server data lives only in TanStack Query; money arrives as strings and is formatted, not computed, on the client; route guards use the same permission keys as the API (UX only — the API is the authority); heavy screens (reports, charts) are lazy-loaded.

## 3. Backend architecture (`apps/api`)

```
apps/api/src/
  config/         env parsing (Zod), constants
  middleware/     requestId/correlation, auth (cookie → session), requirePermission(), rateLimit, error handler, audit context
  modules/
    <module>/
      <module>.routes.ts       HTTP wiring only
      <module>.controller.ts   parse request (Zod) → call service → shape response
      <module>.service.ts      business rules, transactions, permission/scoping checks, audit calls
      <module>.repository.ts   Sequelize queries; returns plain typed objects (money as Decimal)
      <module>.models.ts       Sequelize models
      <module>.types.ts
      index.ts                 public interface other modules may import
  jobs/           pg-boss queue definitions + handlers (import, attendance, payroll, payslips, reports, notifications)
  integrations/   storage (local | s3), mail, pdf
  db/             sequelize instance, migrations/, seeders/
  utils/
  app.ts          express app assembly
  server.ts       HTTP entrypoint
  worker.ts       job worker entrypoint
```

**Module list:** `auth`, `users`, `rbac`, `organization`, `employees`, `employee-imports`, `schedules`, `holidays`, `attendance`, `attendance-imports`, `leaves`, `overtime`, `payroll-config`, `compensation`, `statutory` (contributions + tax tables), `payroll` (periods, runs, adjustments, approvals), `loans`, `payslips`, `bookkeeping`, `reports`, `notifications`, `announcements`, `audit`, `settings`.

**Rule of dependency:** routes → controller → service → repository → models. Services may call other modules' `index.ts` services. Nothing calls into another module's repository or models.

## 4. Database architecture

- One PostgreSQL database, schema `public` for business data, `pgboss` for jobs, `audit` for the audit log (separate grants).
- Two DB roles: `careview_migrator` (DDL, used only by migration step) and `careview_app` (DML; **no UPDATE/DELETE on `audit.*`**, no DDL).
- UUID v7 primary keys (time-ordered, safe to expose); human keys (employee number) are separate unique `TEXT` columns.
- Effective-dated tables use `valid_from DATE, valid_to DATE NULL` + `EXCLUDE USING gist` against overlaps.
- Money `NUMERIC(14,2)`; rates/multipliers `NUMERIC(12,6)`; minutes as `INTEGER`.
- Soft delete (`archived_at`) only for master data; financial rows are never deleted.

Details in [06-database-design.md](06-database-design.md).

## 5. Payroll engine architecture

```mermaid
flowchart LR
    subgraph api["apps/api (I/O side)"]
        R[PayrollRun service] --> L[Input loader<br/>repositories]
        L --> S[Input snapshot<br/>JSON + SHA-256]
        P[Persist results<br/>lines + snapshot + run version]
    end
    subgraph engine["packages/payroll-engine (pure)"]
        E1[computeEmployeePay&#40;input, rules&#41;]
        E1 --> E2[basic pay]
        E2 --> E3[attendance deductions]
        E3 --> E4[premiums: OT · holiday · rest day · ND]
        E4 --> E5[allowances & other earnings]
        E5 --> E6[statutory contributions]
        E6 --> E7[withholding tax]
        E7 --> E8[loans & other deductions]
        E8 --> E9[net pay + validations]
    end
    S --> E1
    E9 --> P
```

- **Pure function:** `computeEmployeePay(input: EmployeePayrollInput, rules: RuleSet): EmployeePayrollResult`. No database, no clock (`asOf` is an input), no randomness → same input always yields the same output.
- **RuleSet** is data: policy version (divisors, rounding, grace periods), premium multipliers, contribution table versions, tax table version. Loaded by the API for the period's dates and passed in.
- **Result** is a list of lines, each `{ code, label, category, quantity, unit, rate, formula, amount, sourceRefs[] }` → this *is* the calculation breakdown shown in the UI and on audit.
- **Reproducibility:** the exact input + rules are stored as a JSON snapshot with a hash beside the run. Re-running the engine on the snapshot must reproduce identical amounts — this is a CI test and a runtime "verify run" admin action.
- **Golden tests:** a folder of fictional employees with hand-verified expected payslips (validated by your payroll/accounting people) runs on every commit.

## 6. Attendance engine architecture

Also in `packages/payroll-engine` (module `attendance/`), also pure.

```
processDay(rawLogs[], shiftInstance, policy, holiday?, approvedLeave?, approvedOT?) → DailyAttendanceResult
```

1. **Shift instance resolution** — from the effective schedule assignment, build the concrete shift window for the date (overnight shifts end the next calendar day; logs are attributed to the shift whose window ± configurable tolerance contains them, not to the calendar date).
2. **Log cleaning (non-destructive)** — collapse duplicate scans within N seconds (configurable, e.g. 60 s); raw logs untouched, the cleaning result records which logs were ignored and why.
3. **Pairing** — pair IN/OUT in sequence; supports multiple pairs per shift (breaks, split shifts). If log type is missing (some devices), infer by alternation and flag *inferred*.
4. **Ambiguity detection** — odd number of logs, OUT before IN, gap patterns that don't match the break policy, logs far outside the shift → **Pending Review**, never guessed.
5. **Metrics** — worked, regular, late, undertime, break, OT candidate (beyond shift), approved OT (intersection with approved OT request), ND minutes (22:00–06:00 overlap), rest-day / holiday flags.
6. **Conditions, not one status** — result carries a set of flags (`PRESENT`, `LATE`, `UNDERTIME`, `OT_UNAPPROVED`, `HOLIDAY`, `REST_DAY`, `ON_LEAVE`, `INCOMPLETE`, `PENDING_REVIEW`…).

## 7. Background job architecture (pg-boss)

| Queue | Policy | Key | Notes |
|---|---|---|---|
| `employee-import` | singleton per batch | `batchId` | chunked commits, progress % |
| `dtr-import` | singleton per batch | `batchId` | raw logs stored, then triggers attendance processing |
| `attendance-process` | singleton per employee+range | `employeeId:range` | recompute idempotent (upsert by employee+date) |
| `payroll-compute` | **singleton per period** | `periodId` | second click returns the running job |
| `payslip-generate` | singleton per run | `runId` | one PDF per employee, skip existing checksums |
| `report-generate` | standard | — | file stored privately, link expires |
| `notifications` | standard + cron | — | regularization reminders, holiday reminders |
| `backup-verify` | cron | — | restores latest dump into a scratch DB and runs checks |

**Duplicate-safety on restart:** jobs write results under a unique key (e.g. `UNIQUE(payroll_run_id, employee_id)`); a re-run of a crashed job upserts/replaces its own draft rows inside one transaction, so a restart can never create a second payroll record or second deduction. Financial postings (loan ledger, leave ledger) happen **only on approval**, inside the approval transaction, with unique keys `(source_type, source_id)`.

Progress: jobs update a `jobs_progress` row; the web polls `GET /api/v1/jobs/:id` (SSE upgrade later if needed).

## 8. File storage architecture

- `StorageDriver` interface: `put`, `getStream`, `delete`, `exists`. Drivers: `local` (Docker volume outside web root) and `s3` (private bucket, SSE enabled).
- Object keys are random (`documents/2026/12/<uuid>`), never derived from names or employee numbers.
- Downloads always go through `GET /api/v1/files/:id` → permission check → stream (or a 60-second pre-signed URL for S3). No public bucket, no static file route.
- Uploads: max size per type, MIME + magic-byte sniffing, extension allow-list (`pdf, jpg, png, xlsx, csv`), malware scan with ClamAV container (recommended for 201 documents), SHA-256 stored for duplicate detection and integrity.

## 9. Security architecture (summary — details in [10-security-privacy.md](10-security-privacy.md))

Request path: Nginx (TLS 1.2+, HSTS, rate limit) → Helmet headers → correlation ID → cookie session auth → CSRF check on mutations → Zod validation → `requirePermission` → service-level scoping (own/department/all) → repository → audit write in the same transaction.

## 10. Deployment architecture (summary — details in [11-deployment-evaluation.md](11-deployment-evaluation.md))

```mermaid
flowchart TB
    subgraph host["Production host (Docker Compose)"]
        N[nginx] --> A[api]
        N --> W[web static]
        A --> D[(postgres)]
        K[worker] --> D
        A --> V[(files volume)]
        K --> V
        C[clamav]
        A --> C
    end
    D -->|nightly dump + WAL| O[(Encrypted offsite backup)]
    V -->|nightly sync| O
    GH[GitHub Actions] -->|build & push images| REG[(Container registry)]
    REG -->|pull tagged release| host
```

## 11. Monorepo layout

```
careview-hris/
  apps/
    web/                 React SPA (section 2)
    api/                 Express API + worker (section 3)
      tests/             Supertest integration tests against Dockerized Postgres
  packages/
    shared/              enums, types, permission keys, formatting helpers (safe for browser)
    validation/          Zod request schemas (safe for browser)
    payroll-engine/      pure payroll + attendance computation (server-only; never imported by web — enforced by ESLint rule)
      tests/golden/      hand-verified fictional payroll cases
  infrastructure/
    docker/              Dockerfiles, nginx.conf
    backup/              backup & restore scripts, restore-test script
    compose/             docker-compose.{dev,staging,prod}.yml
  docs/
    phase-1/             these documents
    runbooks/            restore procedure, incident response, statutory table update procedure
  .github/workflows/     ci.yml, release.yml
  pnpm-workspace.yaml
  README.md
```

## 12. API design conventions

- Base path `/api/v1`, JSON, resource-oriented nouns, kebab-case paths.
- List endpoints: `?page=1&pageSize=25&sort=-dateHired&filter[departmentId]=…&q=…` → `{ data: [], meta: { page, pageSize, total } }`.
- Errors: `{ error: { code: "PAYROLL_RUN_LOCKED", message, details?, correlationId } }` with proper status (400 validation, 401, 403, 404, 409 conflict/state, 422 business rule, 429).
- Long operations return `202 Accepted { jobId }`; poll `GET /jobs/:jobId`.
- State changes are explicit action endpoints, not PATCHing a status field: `POST /payroll-runs/:id/submit`, `/approve`, `/return`, `/release`.
- Idempotency: `Idempotency-Key` header accepted on create/compute/import-confirm endpoints.
- Employee self-service under `/api/v1/me/*` (identity from session only).
- Money in JSON is always a **string** with two decimals (`"12345.67"`).
- OpenAPI generated from Zod schemas; full per-endpoint spec (method, path, permission, request/response schema, errors) is produced **in Phase 2** alongside the code so it cannot drift. Representative endpoints:

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/auth/login` | public (rate-limited) | sets cookies; MFA challenge if enabled |
| POST | `/auth/refresh` | refresh cookie | rotates refresh token; reuse ⇒ revoke session family |
| GET | `/employees` | `employee:read:all` | paginated; sensitive fields masked unless `employee:read:sensitive` |
| POST | `/employee-imports` | `employee:import` | multipart upload → `{ batchId, preview }` |
| POST | `/employee-imports/:id/confirm` | `employee:import` | body: mode, sensitive-field confirmations, reason → `202 { jobId }` |
| POST | `/attendance-imports` | `attendance:import` | format, range, file → preview |
| POST | `/payroll-periods/:id/runs` | `payroll_run:compute` | `202 { jobId, runId }`; singleton per period |
| GET | `/payroll-runs/:id/employees/:employeeId/breakdown` | `payroll_run:read` | itemized lines with formulas |
| POST | `/payroll-runs/:id/approve` | `payroll_run:approve` | 409 if approver = submitter or state ≠ PendingApproval |
| GET | `/me/payslips` | `payslip:read:own` | released only |
| GET | `/me/payslips/:id/pdf` | `payslip:read:own` | streams PDF; audit `payslip.downloaded` |
| POST | `/bookkeeping/runs/:id/journal-entries` | `journal:create` | returns balanced entry or 422 |
