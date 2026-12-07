# Phase 2 — Application Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A running, tested Careview HRIS skeleton: pnpm monorepo, Express API + worker, PostgreSQL with migrations, cookie-based auth with refresh rotation and TOTP MFA, granular RBAC, a hash-chained append-only audit log, company settings, background jobs, the React app shell with role-gated routes, CI, and production Docker images. It ships with **no** HR/payroll features.

**Architecture:** This is a modular monolith (see spec 05). `apps/api` has two entrypoints, `server.ts` for HTTP and `worker.ts` for pg-boss consumers, and the modules follow routes → controller → service → repository. `apps/web` is a Vite React SPA. `packages/shared` and `packages/validation` are browser-safe. `packages/payroll-engine` is server-only and stays a stub until Phase 6. Internal packages export TypeScript source. Vite, Vitest and tsx consume it directly, and the API production build bundles it with tsup.

**Tech Stack:** Node 24 LTS, TypeScript 6.0.x, pnpm workspaces, Express 5, Sequelize 6 + pg, Umzug 3, PostgreSQL 18, pg-boss 12, Zod 4, argon2, jose, otplib, pino, helmet, express-rate-limit, @asteasolutions/zod-to-openapi, React 19, Vite 8, React Router, TanStack Query 5, Tailwind 4 + shadcn/ui, Motion, Vitest, Supertest, React Testing Library, Playwright.

**Spec:** `docs/phase-1/README.md`, together with `04-technology-evaluation.md`, `05-system-architecture.md`, `06-database-design.md` (§1 conventions, identity and platform tables), `03-roles-permissions.md` (§4 safeguards), `10-security-privacy.md` (§1–3, §5, §7–8), `09-ui-ux-design.md` (§2 tokens, §4 shell) and `13-development-roadmap.md` (Phase 2 acceptance).

## Global Constraints

- Node `>=24 <27` (dev machine has v24.11.1). The Docker base image is `node:24-alpine`. pnpm is pinned via `packageManager` to the installed `pnpm@12.21.0`.
- TypeScript is pinned `~6.0.3`, because typescript-eslint supports `<6.1.0`. Do not use TS 7.
- ESM everywhere (`"type": "module"`, `module`/`moduleResolution: "nodenext"` for Node packages and `"bundler"` for web). `strict: true` and `noUncheckedIndexedAccess: true`.
- Package names: `@careview/api`, `@careview/web`, `@careview/shared`, `@careview/validation`, `@careview/payroll-engine`.
- Ports: API `4000`, web dev `5173` (Vite proxies `/api` to `4000`), Postgres `5432`.
- PostgreSQL 18. Primary keys are `uuid DEFAULT uuidv7()` (native in PG18). Timestamps are `timestamptz`. Enums are `text` + `CHECK`. Money is `numeric(14,2)`, which Phase 2 doesn't use yet.
- The schema changes only through Umzug migrations. Never call `sequelize.sync()`.
- DB roles: `careview_migrator` (owner, DDL) and `careview_app` (DML only; on `audit.audit_logs` it has `INSERT, SELECT` only).
- Base path `/api/v1`. Error envelope: `{ "error": { "code": string, "message": string, "details"?: unknown, "correlationId": string } }`. List envelope: `{ "data": T[], "meta": { "page", "pageSize", "total" } }`.
- Cookies:
  - `cv_at`: access JWT, `HttpOnly; Secure; SameSite=Strict; Path=/api`, 10 min.
  - `cv_rt`: opaque refresh token, `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth`.
  - `cv_csrf`: random, readable by JS, `SameSite=Strict; Path=/`.
  - Every mutating request must send header `X-CSRF-Token` equal to `cv_csrf`.
  - `Secure` is dropped only when `NODE_ENV=development|test`.
- Access JWT: HS256 via `jose`. Claims are only `sub` (userId), `sid` (sessionId), `iat` and `exp`. Permissions are never in the token.
- Refresh lifetime:
  - Privileged users (any role other than `EMPLOYEE`): 8 h absolute.
  - Employee-only users: 7 days absolute.
  - Idle timeout: 8 h.
- Argon2id defaults are `memoryCost 19456`, `timeCost 2` and `parallelism 1`. They can be overridden by env.
- Login protection: 10 requests/min per IP on `/auth/login`. After 5 consecutive failures the account gets `locked_until = now + 15 min`. Error messages are generic (`INVALID_CREDENTIALS`).
- MFA (TOTP via otplib) is mandatory for any user holding `SUPER_ADMIN`, `PAYROLL_OFFICER` or `BOOKKEEPER`. There are 10 single-use recovery codes, stored as argon2 hashes.
- Role codes: `SUPER_ADMIN` (HR / Super Admin), `PAYROLL_OFFICER`, `BOOKKEEPER`, `EMPLOYEE`.
- Pino redaction paths include `req.headers.cookie`, `req.headers.authorization`, `*.password`, `*.token`, `*.refreshToken`, `*.mfaSecret`, `*.recoveryCodes` and `*.totp`.
- Seed and demo data are synthetic only. Demo account passwords come from the `DEMO_PASSWORD` env var and are never hard-coded or committed.
- Fixed audit action names in this phase: `auth.login`, `auth.login_failed`, `auth.logout`, `auth.refresh_reuse_detected`, `auth.mfa_enrolled`, `auth.mfa_disabled`, `user.created`, `user.updated`, `user.disabled`, `user.roles_changed`, `session.revoked`, `company.updated`, `settings.updated`.

## Review Focus

1. **Refresh-token reuse race.** Two browser tabs refresh at the same moment. The expected behavior is that one succeeds and the other is retried by the client with the new cookie, without nuking the session. Allow a **10-second grace window** in which the immediately previous token returns the current pair instead of tripping reuse detection. Test: Task 7 `refresh grace window`.
2. **Locked account on the correct password.** A user who is locked and then types the correct password must still get `ACCOUNT_LOCKED` (423) with no session created. Test: Task 7 `locked account rejects correct password`.
3. **Last Super Admin.** HR disables or demotes the last active `SUPER_ADMIN`, or the second-to-last when that would leave fewer than 2. This must be rejected with `422 MIN_SUPER_ADMINS`. Test: Task 9 `cannot drop below two super admins`.
4. **Concurrent audit writes.** Parallel requests must not fork the hash chain: the verifier must still pass after 50 concurrent writes. Test: Task 6 `chain survives concurrent inserts`.
5. **Stale settings edit.** Two HR users edit company settings from stale forms. The second save must get `409 VERSION_CONFLICT` and must not silently overwrite. Test: Task 10 `stale version rejected`.

## Prerequisites (human)

- Start **Docker Desktop**. The daemon was not running at planning time, and every DB-backed test needs it.
- Create `apps/api/.env` from `.env.example`, and set `DEMO_PASSWORD` locally.

---

### Task 1: Monorepo scaffold and shared packages

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `.prettierrc`, `.editorconfig`, `.gitignore`, `.nvmrc`, `README.md`
- Create: `packages/shared/{package.json,tsconfig.json,src/index.ts,src/roles.ts,src/permissions.ts,src/errors.ts}`
- Create: `packages/validation/{package.json,tsconfig.json,src/index.ts,src/auth.ts}`
- Create: `packages/payroll-engine/{package.json,tsconfig.json,src/index.ts,src/money.ts}`
- Test: `packages/shared/src/permissions.test.ts`, `packages/payroll-engine/src/money.test.ts`

**Interfaces:**
- Produces:
  - `ROLE_CODES = ['SUPER_ADMIN','PAYROLL_OFFICER','BOOKKEEPER','EMPLOYEE'] as const` and `type RoleCode`.
  - `PRIVILEGED_ROLES: readonly RoleCode[]`, which is the first three.
  - `PERMISSIONS` as a const object mapping key to `{ description: string; sensitive: boolean }`. Phase 2 keys: `user:read`, `user:create`, `user:update`, `user:disable`, `role:read`, `role:assign`, `session:revoke_any`, `audit:read`, `company:read`, `company:update`, `settings:read`, `settings:update`, `job:read`. Also `type PermissionKey`.
  - `DEFAULT_ROLE_PERMISSIONS: Record<RoleCode, PermissionKey[]>`:
    - `SUPER_ADMIN` gets all of them.
    - `PAYROLL_OFFICER` and `BOOKKEEPER` get `company:read`, `settings:read` and `job:read`.
    - `EMPLOYEE` gets none.
  - `ERROR_CODES` as a const union (`VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`, `VERSION_CONFLICT`, `INVALID_CREDENTIALS`, `ACCOUNT_LOCKED`, `MFA_REQUIRED`, `MFA_ENROLLMENT_REQUIRED`, `MFA_INVALID`, `CSRF_INVALID`, `RATE_LIMITED`, `MIN_SUPER_ADMINS`, `PRIVILEGE_ESCALATION`, `INTERNAL`).
  - Validation: `loginSchema` (`{ email: z.email(), password: z.string().min(1).max(256) }`), `totpSchema` (`{ code: z.string().regex(/^\d{6}$/) }`), `recoveryCodeSchema`.
  - Payroll engine: `money(value: string | Decimal): Decimal`, `toMoneyString(d: Decimal): string` (2 dp, `ROUND_HALF_UP`), plus a configured `Decimal` (precision 40, `ROUND_HALF_UP`).

- [ ] **Step 1:** `git init`. Make the first commit `chore: add phase 1 docs` containing only `docs/`.
- [ ] **Step 2:** Create the root files. Root scripts:
  - `dev` runs the api and web dev servers in parallel.
  - `build`, `lint` (`eslint .`) and `typecheck` (`pnpm -r typecheck`).
  - `test` (`vitest run` via workspace projects).
  - `db:up` (`docker compose -f infrastructure/compose/docker-compose.dev.yml up -d`) and `db:migrate`.
  - `.gitignore` covers `node_modules`, `dist`, `.env`, `.env.*` (except `.env.example`), `coverage`, `playwright-report`, `*.local`.
- [ ] **Step 3:** ESLint flat config using typescript-eslint. Add a `no-restricted-imports` rule in `apps/web/**` that forbids `@careview/payroll-engine`.
- [ ] **Step 4: Write the failing tests.**
  - `permissions.test.ts`: every key in `DEFAULT_ROLE_PERMISSIONS` exists in `PERMISSIONS`; `SUPER_ADMIN` holds every key; `EMPLOYEE` holds none.
  - `money.test.ts`: `toMoneyString(money('0.1').plus('0.2')) === '0.30'`; `toMoneyString(money('24770.115')) === '24770.12'`; `toMoneyString(money('-129.315')) === '-129.32'`.
- [ ] **Step 5:** Run `pnpm test`. Expected: FAIL, because the modules are missing.
- [ ] **Step 6:** Implement the three packages. Each `package.json` has `"exports": { ".": "./src/index.ts" }` and a `typecheck` script (`tsc --noEmit`).
- [ ] **Step 7:** Run `pnpm test && pnpm lint && pnpm typecheck`. Expected: all pass.
- [ ] **Step 8:** Commit: `chore: scaffold monorepo and shared packages`.

### Task 2: Local Postgres and API skeleton (health, errors, logging)

**Files:**
- Create: `infrastructure/compose/docker-compose.dev.yml`, `infrastructure/docker/postgres/init/01-roles.sql`
- Create: `apps/api/{package.json,tsconfig.json,vitest.config.ts,.env.example}`
- Create: `apps/api/src/{app.ts,server.ts}`, `src/config/env.ts`, `src/utils/logger.ts`, `src/utils/app-error.ts`, `src/middleware/{request-id.ts,error-handler.ts,not-found.ts}`, `src/modules/health/health.routes.ts`
- Test: `apps/api/tests/health.test.ts`, `apps/api/src/config/env.test.ts`

**Interfaces:**
- Produces:
  - `env` (frozen, Zod-parsed) with `NODE_ENV`, `PORT`, `DATABASE_URL` (app role), `DATABASE_URL_MIGRATOR`, `DATABASE_URL_TEST`, `DATABASE_URL_TEST_MIGRATOR`, `JWT_SECRET` (min 32 chars), `DATA_ENCRYPTION_KEY` (base64, 32 bytes), `MFA_ISSUER` (default `Careview HRIS`), `CORS_ORIGIN`, `DEMO_PASSWORD` (optional, refused when `NODE_ENV=production`) and `ARGON2_MEMORY_COST`.
  - `class AppError extends Error { constructor(status: number, code: ErrorCode, message: string, details?: unknown) }`.
  - `createApp(deps: AppDeps): express.Express`.
  - `logger: pino.Logger`.
- Compose: service `postgres` uses `postgres:18`, a volume `pgdata`, a healthcheck, and the init script. The script creates roles `careview_migrator` and `careview_app` and databases `careview` and `careview_test`, both owned by the migrator, and grants `CONNECT` to app. Dev passwords appear only in `.env.example` and the compose file, and are marked dev-only.

- [ ] **Step 1: Write the failing tests.**
  - `GET /healthz` returns 200 `{status:'ok'}`.
  - `GET /api/v1/nope` returns 404 with `error.code === 'NOT_FOUND'` and a `correlationId` that equals the `X-Request-Id` response header.
  - A route throwing `new AppError(422,'CONFLICT','x')` returns that status and code.
  - An unknown thrown error returns 500 `INTERNAL`, with no stack in the body.
  - `env.test.ts`: parsing fails when `JWT_SECRET` is shorter than 32, and when `DEMO_PASSWORD` is set while `NODE_ENV=production`.
- [ ] **Step 2:** Run `pnpm --filter @careview/api test`. Expected: FAIL.
- [ ] **Step 3:** Implement the app wiring in this order: `helmet()`, `cors({origin: env.CORS_ORIGIN, credentials:true})`, `express.json({limit:'1mb'})`, `cookie-parser`, `requestId` (honors an incoming `X-Request-Id` only if it is a UUID, otherwise generates one), `pino-http`, routes, `notFound`, `errorHandler`. `/readyz` is added in Task 3 because it needs the DB.
- [ ] **Step 4:** Run the tests. Expected: PASS. Then run `pnpm db:up`. Expected: postgres becomes healthy.
- [ ] **Step 5:** Commit: `feat(api): express skeleton with health, errors, logging`.

### Task 3: Database layer, migrator and test DB harness

**Files:**
- Create: `apps/api/src/db/{sequelize.ts,migrator.ts,migrate-cli.ts,tx-adapter.ts}`, `src/db/migrations/0001-extensions-and-grants.ts`
- Create: `apps/api/tests/setup/{global-setup.ts,db.ts}`
- Modify: `apps/api/src/modules/health/health.routes.ts`, to add `/readyz`
- Test: `apps/api/tests/db.test.ts`

**Interfaces:**
- Produces:
  - `createSequelize(url: string): Sequelize`.
  - `sequelize`, the app instance.
  - `createMigrator(url: string): Umzug`. It reads `src/db/migrations/*.ts`, each exporting `up({ context: queryInterface })` and `down`, with storage `SequelizeStorage` (table `schema_migrations`).
  - `runMigrations(url)`.
  - `sequelizeTxAdapter(t: Transaction): { executeSql(text: string, values?: unknown[]): Promise<{ rows: unknown[] }> }`, for pg-boss `{ db }`.
  - Test helpers `resetDb(): Promise<void>` (truncates all public tables except `schema_migrations`) and `testSequelize`.
- Migration 0001:
  - Creates schemas `audit` and `pgboss`, and the extension `citext`.
  - `ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO careview_app`, plus usage on sequences.
  - Grants usage on schemas `audit` and `pgboss` to the app role.
  - Gives the app role full access to `pgboss`, because pg-boss manages its own tables.
- Global test setup: run migrations against `DATABASE_URL_TEST_MIGRATOR` once per run.

- [ ] **Step 1: Write the failing tests.**
  - `SELECT uuidv7()` returns a UUID whose version nibble is `7`.
  - `GET /readyz` returns 200 when the DB is reachable.
  - Connected as `careview_app`, `CREATE TABLE x(id int)` in `public` fails with permission denied.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. `/readyz` runs `SELECT 1` and returns 503 `{status:'unavailable'}` on failure. The `pnpm db:migrate` script runs `migrate-cli.ts` with tsx and `DATABASE_URL_MIGRATOR`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): sequelize, umzug migrations, test db harness`.

### Task 4: Identity and platform schema

**Files:**
- Create: `apps/api/src/db/migrations/0002-identity.ts`, `0003-company-settings.ts`, `0004-jobs-progress.ts`
- Create: `apps/api/src/modules/users/users.models.ts`, `src/modules/rbac/rbac.models.ts`, `src/modules/auth/auth.models.ts` (Session, RecoveryCode), `src/modules/settings/settings.models.ts`
- Test: `apps/api/tests/schema.test.ts`

**Interfaces:**
- Produces tables, following spec 06 identity and platform:
  - `users`: id, `email citext UNIQUE`, password_hash, `status CHECK IN ('ACTIVE','DISABLED')`, mfa_secret_enc bytea null, mfa_enabled bool, failed_attempts int, locked_until, last_login_at, `employee_id uuid null UNIQUE` (no FK yet; the FK is added in Phase 3), version int, plus audit cols.
  - `roles` (code UNIQUE, name, is_system), `permissions` (key UNIQUE, description, is_sensitive), `role_permissions` (PK pair), `user_roles` (PK pair, granted_by, granted_at).
  - `sessions`: id, user_id FK, `refresh_token_hash text UNIQUE`, `previous_token_hash text null`, `rotated_at timestamptz null`, family_id uuid, expires_at, last_used_at, revoked_at, revoke_reason, ip, user_agent.
  - `mfa_recovery_codes`: id, user_id, code_hash, used_at.
  - `companies` (legal_name, trade_name, address, tin_enc, sss_employer_no, philhealth_employer_no, pagibig_employer_no, rdo_code, logo_file_id null, version).
  - `system_settings`: key PK, value jsonb, version.
  - `jobs_progress`: job_id PK text, queue, status `CHECK IN ('QUEUED','RUNNING','COMPLETED','FAILED')`, progress int 0–100, message, result jsonb, created_by.
  - Sequelize models are typed with `InferAttributes`/`InferCreationAttributes`.
- 0002 also seeds `roles` and `permissions` from `@careview/shared` (`ROLE_CODES`, `PERMISSIONS`, `DEFAULT_ROLE_PERMISSIONS`) inside the migration.

- [ ] **Step 1: Write the failing tests.**
  - All four roles exist.
  - `SUPER_ADMIN` holds every permission key.
  - Inserting two users with emails differing only by case violates the unique constraint.
  - `jobs_progress.progress = 101` violates the check.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the migrations and models.
- [ ] **Step 4:** Run the tests. Expected: PASS. `down` migrations roll back cleanly (`migrator.down({to:0})` and then up again succeeds).
- [ ] **Step 5:** Commit: `feat(db): identity, company, settings, jobs schema`.

### Task 5: Field encryption utility

**Files:**
- Create: `apps/api/src/utils/crypto.ts`
- Test: `apps/api/src/utils/crypto.test.ts`

**Interfaces:**
- Produces:
  - `encrypt(plaintext: string): Buffer`. Format: `[1-byte key version][12-byte IV][ciphertext][16-byte tag]`, AES-256-GCM, key from `DATA_ENCRYPTION_KEY`.
  - `decrypt(buf: Buffer): string`.
  - `blindIndex(value: string): string`, HMAC-SHA256 hex, with the key derived via HKDF from the same secret and info `careview-blind-index`.
  - `last4(value: string): string`.

- [ ] **Step 1: Write the failing tests.**
  - Round trip: `decrypt(encrypt('34-1234567-8')) === '34-1234567-8'`.
  - Encrypting the same input twice gives different buffers.
  - A tampered byte throws.
  - `blindIndex` is deterministic and differs from a plain SHA-256.
  - `last4('34-1234567-8') === '5678'` (digits only).
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement with `node:crypto`. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): aes-gcm field encryption and blind index`.

### Task 6: Append-only, hash-chained audit log

**Files:**
- Create: `apps/api/src/db/migrations/0005-audit.ts`, `apps/api/src/modules/audit/{audit.service.ts,audit.repository.ts,audit.routes.ts,audit.controller.ts,canonical-json.ts,index.ts}`, `src/middleware/audit-context.ts`
- Test: `apps/api/src/modules/audit/canonical-json.test.ts`, `apps/api/tests/audit.test.ts`

**Interfaces:**
- Table `audit.audit_logs`: id bigserial, occurred_at timestamptz default now(), actor_user_id uuid null, actor_ip text, action text, resource_type text, resource_id text, reason text, before jsonb, after jsonb, correlation_id text, prev_hash char(64), hash char(64).
  - A trigger raises on UPDATE or DELETE.
  - `REVOKE UPDATE, DELETE, TRUNCATE ON audit.audit_logs FROM careview_app; GRANT INSERT, SELECT`.
- Produces:
  - `canonicalJson(v: unknown): string`: keys sorted recursively, no whitespace.
  - `auditService.record(entry: AuditEntry, opts: { transaction?: Transaction }): Promise<void>`, where `AuditEntry = { action: AuditAction; resourceType: string; resourceId?: string; reason?: string; before?: unknown; after?: unknown; actorUserId?: string | null; actorIp?: string; correlationId: string }`.
  - `auditService.verifyChain(): Promise<{ ok: true; count: number } | { ok: false; brokenAtId: string }>`.
  - `getAuditContext(req): { actorUserId, actorIp, correlationId }`.
  - `GET /api/v1/audit-logs` (permission `audit:read`) is paginated, with filters `action`, `resourceType`, `resourceId`, `actorUserId`, `from` and `to`.
- Hashing: `hash = sha256(prev_hash + canonicalJson({occurred_at ISO, actor_user_id, action, resource_type, resource_id, reason, before, after, correlation_id}))`. The genesis `prev_hash` is `'0'.repeat(64)`. `record` takes `pg_advisory_xact_lock(hashtext('audit_chain'))` and then reads the last hash, inside the caller's transaction or its own.
- Masking: before writing, the service replaces values of keys matching `/password|token|secret|sss|tin|philhealth|pagibig|account_?no/i` with `'[REDACTED]'`.

- [ ] **Step 1: Write the failing tests.**
  - canonicalJson: `canonicalJson({b:1,a:{d:2,c:3}}) === '{"a":{"c":3,"d":2},"b":1}'`.
  - Record 3 entries, then `verifyChain()` returns `{ok:true,count:3}`.
  - A raw `UPDATE audit.audit_logs SET action='x'` as the app role fails.
  - Tampering via the migrator role (disable the trigger, update, re-enable) makes `verifyChain()` return `{ok:false}` with that id.
  - **chain survives concurrent inserts:** 50 `record()` calls run with `Promise.all`, and the verifier still returns ok with count 50.
  - Redaction: `after:{password:'x', name:'A'}` is stored as `{password:'[REDACTED]', name:'A'}`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Add the `pnpm audit:verify` script, which runs `verifyChain` via tsx and exits non-zero on failure.
- [ ] **Step 6:** Commit: `feat(audit): append-only hash-chained audit log`.

### Task 7: Authentication (password, sessions, refresh rotation, CSRF, lockout)

**Files:**
- Create: `apps/api/src/modules/auth/{auth.routes.ts,auth.controller.ts,auth.service.ts,auth.repository.ts,password.ts,tokens.ts,cookies.ts,index.ts}`, `src/middleware/{authenticate.ts,csrf.ts,rate-limit.ts}`
- Test: `apps/api/tests/auth.test.ts`, `apps/api/src/modules/auth/password.test.ts`

**Interfaces:**
- Produces:
  - `hashPassword(pw: string): Promise<string>`, `verifyPassword(hash: string, pw: string): Promise<boolean>`.
  - `signAccessToken({ userId, sessionId }): Promise<string>`, `verifyAccessToken(token): Promise<{ userId: string; sessionId: string }>`.
  - Refresh token = 32 random bytes as base64url. Only its SHA-256 is stored.
  - `authenticate` middleware: reads `cv_at`, verifies it, checks the session is not revoked or expired and the user is `ACTIVE`, then sets `req.auth = { userId, sessionId }`. On failure it returns `401 UNAUTHENTICATED`.
  - `csrf` middleware: for POST/PUT/PATCH/DELETE under `/api/v1`, except `/auth/login`, `/auth/refresh` and `/auth/mfa/verify-login`, the header must equal the cookie. Otherwise `403 CSRF_INVALID`.
  - Endpoints:
    - `POST /auth/login` `{email,password}`.
      - Success with MFA not required: `200 { user: MeDto }` and sets all three cookies.
      - MFA enabled: `200 { mfaRequired: true }` and sets a short-lived (5 min) `cv_mfa` HttpOnly cookie holding a signed pending-login token.
      - MFA required but not enrolled: `200 { mfaEnrollmentRequired: true }`, plus a session limited to the MFA enrollment endpoints (`sessions.scope = 'MFA_ENROLL'`). Add a `scope` column in this task's migration `0006-session-scope.ts`.
    - `POST /auth/refresh` rotates the refresh token.
    - `POST /auth/logout` revokes the session and clears cookies.
    - `GET /auth/me` returns `MeDto = { id, email, roles: RoleCode[], permissions: PermissionKey[], mfaEnabled, mustEnrollMfa }`. Export the `MeDto` type from `packages/shared/src/auth.ts` and re-export it from the package index.
    - `POST /auth/sessions/revoke-all` revokes the caller's other sessions.
- Rotation algorithm:
  - Look up the session by `refresh_token_hash`. If found and active: generate a new token, set `previous_token_hash = old`, `rotated_at = now`, `refresh_token_hash = new`.
  - If not found, look up by `previous_token_hash`:
    - Found with `rotated_at` within 10 s: re-issue the current pair (Review Focus #1). Store the plaintext of the latest token only in memory for 10 s, in an LRU keyed by session id. If it isn't there, return `401` without revoking.
    - Found but older than 10 s: revoke **all** sessions with that `family_id` and audit `auth.refresh_reuse_detected`.
- Lockout: on a wrong password, `failed_attempts += 1`, and at 5 set `locked_until = now()+15m`. A correct password resets it to 0. A locked user returns `423 ACCOUNT_LOCKED`, even with the correct password.

- [ ] **Step 1: Write the failing tests** (Supertest with an agent that keeps cookies):
  - `login sets cookies`: response cookie flags include `HttpOnly` and `SameSite=Strict` on `cv_at` and `cv_rt`.
  - `wrong password` returns 401 `INVALID_CREDENTIALS` and audits `auth.login_failed`.
  - `unknown email` returns the same 401 body as a wrong password.
  - `locked account rejects correct password`: after 5 failures, the correct password returns 423 and creates no new session row.
  - `refresh rotates`: the old token can't be reused after 11 s. Use fake timers or inject a clock: `authService` takes `now: () => Date`. Reuse revokes the family and both sessions are invalid.
  - `refresh grace window`: a second refresh with the old token within 10 s returns 200 and the session stays active.
  - `csrf`: a POST without the header returns 403 `CSRF_INVALID`.
  - `logout` makes `/auth/me` return 401.
  - `disabled user`: an existing access token returns 401 on the next request.
  - `rate limit`: the 11th login in a minute from the same IP returns 429 `RATE_LIMITED`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(auth): cookie sessions with refresh rotation, csrf, lockout`.

### Task 8: TOTP MFA and recovery codes

**Files:**
- Create: `apps/api/src/modules/auth/{mfa.service.ts,mfa.routes.ts}`
- Test: `apps/api/tests/mfa.test.ts`

**Interfaces:**
- Produces:
  - `POST /auth/mfa/enroll/start` returns `{ otpauthUrl, secretBase32 }` and stores the secret encrypted (Task 5) but not yet enabled.
  - `POST /auth/mfa/enroll/confirm` `{code}` sets `mfa_enabled = true`, returns `{ recoveryCodes: string[10] }` (format `XXXX-XXXX`, base32), revokes the enrollment-scoped session and issues a full session.
  - `POST /auth/mfa/verify-login` `{code}` or `{recoveryCode}` reads `cv_mfa` and completes the login. A recovery code is single-use.
  - `POST /auth/mfa/disable` requires permission `session:revoke_any` (a Super Admin resetting another user) with body `{userId, reason}`. Users can't disable their own MFA while holding a privileged role.
  - TOTP: otplib, 30 s step, window ±1, issuer `env.MFA_ISSUER`.

- [ ] **Step 1: Write the failing tests.**
  - A privileged user logging in without MFA gets `mfaEnrollmentRequired`. The scoped session gets 403 `MFA_ENROLLMENT_REQUIRED` on `/auth/me`-protected business routes, but the enroll routes are allowed.
  - Enroll → confirm with a generated code → recovery codes length 10.
  - The next login returns `mfaRequired`. `verify-login` with a valid code returns 200 and full cookies. A wrong code returns 401 `MFA_INVALID`. Five wrong codes count toward lockout.
  - A recovery code works once and fails on the second use.
  - An employee-only user logs in without being asked for MFA.
  - The audit log has `auth.mfa_enrolled`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(auth): mandatory totp mfa for privileged roles`.

### Task 9: RBAC enforcement and user/role administration

**Files:**
- Create: `apps/api/src/modules/rbac/{rbac.service.ts,rbac.repository.ts,require-permission.ts,index.ts}`, `apps/api/src/modules/users/{users.routes.ts,users.controller.ts,users.service.ts,users.repository.ts,index.ts}`, `packages/validation/src/users.ts`
- Test: `apps/api/tests/rbac.test.ts`, `apps/api/tests/permission-matrix.test.ts`

**Interfaces:**
- Produces:
  - `rbacService.getEffectivePermissions(userId): Promise<Set<PermissionKey>>`, cached in memory for 30 s and invalidated on role change.
  - `requirePermission(...keys: PermissionKey[])`: middleware requiring all keys, otherwise `403 FORBIDDEN`.
  - `rbacService.assignRoles(actorId, targetUserId, roles: RoleCode[], reason: string)`.
  - Endpoints:
    - `GET /users` (`user:read`), paginated, with `q` and `status` filters.
    - `POST /users` (`user:create`) `{email, roles, employeeId?}`. Returns `{ user, activationToken }` in non-production only. Production activation by email arrives with Phase 9 notifications; until then HR shares a one-time activation link shown once in the UI.
    - `POST /auth/activate` `{token, password}`, a public endpoint: the token is single-use, hashed and valid for 72 h. Add the `user_activation_tokens` table in migration `0007-activation.ts`.
    - `PATCH /users/:id` (`user:update`) uses optimistic `version`.
    - `POST /users/:id/disable` (`user:disable`) `{reason}`.
    - `PUT /users/:id/roles` (`role:assign`) `{roles, reason}`.
    - `GET /roles` (`role:read`).
    - `POST /users/:id/sessions/revoke` (`session:revoke_any`).
- Safeguards (spec 03 §4), all audited:
  - Actor can't change their own roles: `422 PRIVILEGE_ESCALATION`.
  - Actor can't grant a role whose permissions are not a subset of their own: `PRIVILEGE_ESCALATION`.
  - Active `SUPER_ADMIN` count must stay ≥ 2 after disable or role change, except during the bootstrap of the first two: `422 MIN_SUPER_ADMINS`.
  - Role change or disable revokes all of the target's sessions.

- [ ] **Step 1: Write the failing tests.**
  - **cannot drop below two super admins:** with exactly 2 SAs, disabling one returns 422 `MIN_SUPER_ADMINS`. With 3, it succeeds.
  - Self role change returns 422.
  - After a role change, the target's old access token gets 401 on the next request (its session was revoked).
  - `permission-matrix.test.ts`: a table of `[method, path, requiredPermission]` for every Phase 2 protected route, built from an exported `routeRegistry` in `app.ts`. Every route is called as each of the 4 roles, and the test asserts 2xx/4xx-but-not-403 exactly when the role holds the permission, and 403 otherwise. The test fails if any `/api/v1` route other than the public allow-list (`/auth/login`, `/auth/refresh`, `/auth/activate`, `/auth/mfa/verify-login`) is missing from the registry.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(rbac): permission enforcement and user/role admin with safeguards`.

### Task 10: Company profile and system settings

**Files:**
- Create: `apps/api/src/modules/settings/{settings.routes.ts,settings.controller.ts,settings.service.ts,settings.repository.ts,index.ts}`, `packages/validation/src/settings.ts`
- Test: `apps/api/tests/settings.test.ts`

**Interfaces:**
- Produces:
  - `GET /company` (`company:read`) returns the company with `tinLast4` only.
  - `PUT /company` (`company:update`) `{...fields, version}`. The TIN is encrypted on write.
  - `GET /settings` (`settings:read`) returns all keys.
  - `PUT /settings/:key` (`settings:update`) `{value, version}`.
  - Allowed keys in Phase 2, validated per key by a Zod map:
    - `app.timezone` (default `'Asia/Manila'`)
    - `app.currency` (default `'PHP'`)
    - `payslip.certifierName`
    - `payslip.certifierTitle`
    - `payslip.acknowledgementText`
    - `payslip.formCode`
  - Migration 0003 seeds one company row with placeholder legal name `'Company name not set'` and the default settings.

- [ ] **Step 1: Write the failing tests.**
  - **stale version rejected:** two PUTs with the same `version` mean the second returns 409 `VERSION_CONFLICT`.
  - The TIN never appears in a response, only `tinLast4`.
  - An unknown settings key returns 400 `VALIDATION_FAILED`.
  - An update writes `company.updated` with a redacted TIN in before/after.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(settings): company profile and versioned system settings`.

### Task 11: Background jobs (pg-boss worker, progress API)

**Files:**
- Create: `apps/api/src/jobs/{boss.ts,queues.ts,progress.ts,handlers/system-ping.ts}`, `apps/api/src/worker.ts`, `apps/api/src/modules/jobs/{jobs.routes.ts,jobs.controller.ts}`
- Test: `apps/api/tests/jobs.test.ts`

**Interfaces:**
- Produces:
  - `createBoss(url): PgBoss` (schema `pgboss`).
  - `QUEUES = { systemPing: 'system-ping' } as const`. Later phases add to this.
  - `enqueue(name, data, { transaction?, singletonKey?, createdBy }): Promise<string>`. It uses `{ db: sequelizeTxAdapter(t) }` when given a transaction, and inserts a `jobs_progress` row `QUEUED` in the same transaction.
  - `reportProgress(jobId, pct, message?)`, `completeJob(jobId, result)`, `failJob(jobId, err)`.
  - `GET /api/v1/jobs/:id` (`job:read`; the creator can always read their own) returns `{ id, queue, status, progress, message, result }`.
  - `worker.ts` starts the boss, registers handlers, and shuts down gracefully on SIGTERM.

- [ ] **Step 1: Write the failing tests.**
  - `enqueue` inside a transaction that is rolled back leaves no job and no progress row.
  - A committed enqueue followed by an in-test worker processing `system-ping` reaches status `COMPLETED` with `progress 100`.
  - `singletonKey` makes a second enqueue while the first is active return the same job id. This uses a queue with policy `singleton`.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(jobs): pg-boss worker with transactional enqueue and progress`.

### Task 12: OpenAPI generation

**Files:**
- Create: `apps/api/src/openapi/{registry.ts,generate.ts}`. Modify each module's routes to register paths.
- Test: `apps/api/tests/openapi.test.ts`

**Interfaces:**
- Produces:
  - `registry: OpenAPIRegistry`.
  - `generateOpenApi(): OpenAPIObject` (3.1, title `Careview HRIS API`, version from package.json).
  - `GET /api/docs` (Swagger UI) and `/api/docs/openapi.json` exist only when `NODE_ENV !== 'production'`.
  - Script `pnpm --filter @careview/api openapi` writes `docs/api/openapi.json`.

- [ ] **Step 1: Write the failing tests.**
  - The generated spec contains every path in `routeRegistry` (Task 9).
  - Every path has an `x-permission` extension or is in the public allow-list.
  - In production mode, `/api/docs` returns 404.
- [ ] **Step 2:** Run the tests. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(api): openapi generated from zod schemas`.

### Task 13: Web app foundation (auth flow, app shell, role-gated routes)

**Files:**
- Create: `apps/web/` via Vite React-TS. Create: `src/app/{router.tsx,providers.tsx}`, `src/services/http.ts`, `src/features/auth/{api.ts,LoginPage.tsx,MfaVerifyPage.tsx,MfaEnrollPage.tsx,ActivatePage.tsx,RequireAuth.tsx,RequirePermission.tsx}`, `src/layouts/{AppShell.tsx,Sidebar.tsx,Topbar.tsx,CommandPalette.tsx,EmployeeShell.tsx}`, `src/features/dashboard/{HrDashboard.tsx,PayrollDashboard.tsx,BookkeepingDashboard.tsx,EmployeeHome.tsx}`, `src/features/admin/{UsersPage.tsx,CompanySettingsPage.tsx}`, `src/stores/ui.ts`, `src/styles/{globals.css,tokens.css}`, `src/lib/nav.ts`
- Test: `apps/web/src/features/auth/LoginPage.test.tsx`, `apps/web/src/features/auth/RequirePermission.test.tsx`, `apps/web/src/lib/nav.test.ts`

**Interfaces:**
- Consumes: the API endpoints from Tasks 7–10, and `MeDto`, `PermissionKey` and `RoleCode` from `@careview/shared`.
- Produces:
  - `http`, an Axios instance with base `/api/v1` and `withCredentials`. A request interceptor copies the `cv_csrf` cookie to `X-CSRF-Token`. On 401 the response interceptor calls `/auth/refresh` once (a single in-flight promise shared by concurrent 401s), retries, and redirects to `/login` on a second failure.
  - `useMe()` (TanStack Query key `['me']`) and `usePermission(key): boolean`.
  - `buildNav(me: MeDto): NavItem[]`, which filters items by permission. Phase 2 items: Dashboard (all), Users (`user:read`), Roles (`role:read`), Company & Settings (`company:read`), Audit log (`audit:read`).
  - Landing route by role, highest first: `SUPER_ADMIN` → `/hr`, `PAYROLL_OFFICER` → `/payroll`, `BOOKKEEPER` → `/bookkeeping`, `EMPLOYEE` → `/me` (EmployeeShell with bottom nav under 768 px).
  - Tokens: CSS variables from spec 09 §2 (brand `#4F46E5`, dark `#4338CA`, navy `#0F172A`, teal `#14B8A6`, background `#F8FAFC`, plus the AA text variants `#047857`, `#B45309`, `#B91C1C`, `#0F766E` and dark-mode link `#A5B4FC`). Fonts: Plus Jakarta Sans, Inter and Geist Mono, self-hosted via `@fontsource` packages. Light and dark theme via `data-theme` on `<html>`, persisted in Zustand (`ui` store: `sidebarCollapsed`, `theme`).
  - shadcn/ui is initialized with the Tailwind v4 setup. The components installed in Phase 2 are button, input, label, card, dialog, dropdown-menu, sheet, sonner, tooltip, command, table, badge, form, input-otp.
  - Motion: route transition fade (150 ms) and sidebar width animation. Both are disabled under `prefers-reduced-motion`.

- [ ] **Step 1: Write the failing tests.**
  - `nav.test.ts`: `buildNav` for an employee-only `MeDto` returns only Dashboard. For `SUPER_ADMIN` it returns all 5.
  - `RequirePermission.test.tsx`: renders children when permitted, and the "You don't have access" page otherwise.
  - `LoginPage.test.tsx` (MSW to mock the API): submitting valid credentials navigates to the role landing page. An `mfaRequired` response navigates to `/login/mfa`. A 423 shows "Account locked. Try again in 15 minutes."
- [ ] **Step 2:** Run `pnpm --filter @careview/web test`. Expected: FAIL. **Step 3:** Implement. **Step 4:** Run the tests. Expected: PASS. Then run `pnpm dev`, log in manually as the demo HR user (Task 14 seed) and see the shell.
- [ ] **Step 5:** Commit: `feat(web): auth flow, app shell, role-gated routes`.

### Task 14: Demo seed and Playwright smoke

**Files:**
- Create: `apps/api/src/db/seeders/demo.ts`, `e2e/{playwright.config.ts,auth.spec.ts}`, `e2e/utils/totp.ts`
- Test: `e2e/auth.spec.ts`

**Interfaces:**
- Produces: `pnpm db:seed:demo`, which refuses to run when `NODE_ENV=production` and requires `DEMO_PASSWORD`. It creates:
  - `hr.admin@demo.careview.test` and `hr.admin2@demo.careview.test` (both `SUPER_ADMIN`; two are needed for the safeguard)
  - `payroll@demo.careview.test` (`PAYROLL_OFFICER`)
  - `bookkeeping@demo.careview.test` (`BOOKKEEPER`)
  - `employee@demo.careview.test` (`EMPLOYEE`)
  - Privileged demo users get MFA pre-enrolled with secrets generated at seed time and written to the gitignored `e2e/.demo-secrets.json`. The seed is idempotent (upsert by email).

- [ ] **Step 1: Write the failing e2e tests.**
  - Each of the 4 roles logs in (privileged roles complete TOTP from the secrets file) and lands on its dashboard heading.
  - The employee visiting `/hr/users` sees the no-access page, and a direct `GET /api/v1/users` returns 403.
  - Logout returns to `/login`.
- [ ] **Step 2:** Run `pnpm e2e`. Expected: FAIL. **Step 3:** Implement the seed and any missing UI. **Step 4:** Run `pnpm e2e`. Expected: PASS.
- [ ] **Step 5:** Commit: `test(e2e): demo seed and role login smoke`.

### Task 15: Production images, CI, backup scripts

**Files:**
- Create: `infrastructure/docker/{api.Dockerfile,web.Dockerfile,nginx.conf}`, `infrastructure/compose/docker-compose.prod.yml`, `infrastructure/backup/{backup.sh,restore.sh,restore-test.sh}`, `docs/runbooks/restore.md`, `.github/workflows/ci.yml`, `.github/dependabot.yml`
- Modify: `apps/api/package.json` (adds a `build` script that uses tsup to bundle `src/server.ts`, `src/worker.ts` and `src/db/migrate-cli.ts` with `noExternal: [/^@careview\//]`)

**Interfaces:**
- Images:
  - API image: multi-stage on `node:24-alpine`, non-root `node` user, `CMD node dist/server.js`. The worker runs the same image with `node dist/worker.js`.
  - Web image: nginx serving `apps/web/dist`. `nginx.conf` sets the SPA fallback, proxies `/api` to `api:4000`, adds security headers (CSP `default-src 'self'`, `frame-ancestors 'none'`, HSTS when TLS) and limits `client_max_body_size 10m`.
- Prod compose: services `postgres`, `migrate` (one-shot, runs `dist/migrate-cli.js` with the migrator URL), `api`, `worker` and `web`. API and worker depend on migrate completing successfully. Secrets come via `env_file: .env.production`, which is gitignored.
- Backup scripts:
  - `backup.sh`: `pg_dump -Fc` piped through `age -r $BACKUP_AGE_RECIPIENT` into `$BACKUP_DIR/careview-YYYYmmdd-HHMM.dump.age`, plus retention pruning (14 daily). It writes the audit chain head hash into `backup.log`.
  - `restore-test.sh`: restores the latest dump into a scratch DB container, runs `audit:verify` and row counts, and exits non-zero on failure.
- CI (`ci.yml`): on PR and push to `main`. Node 24 and pnpm, `pnpm install --frozen-lockfile`, `lint`, `typecheck`, then `test` with a `postgres:18` service (init SQL applied), `build`, and Playwright e2e on push to `main` only.

- [ ] **Step 1:** Build the images locally: `docker compose -f infrastructure/compose/docker-compose.prod.yml build`. Expected: success.
- [ ] **Step 2:** `docker compose ... up -d`, then `curl -s localhost/healthz` returns `{"status":"ok"}`, `curl -s localhost/readyz` returns ok, and the `docker compose logs migrate` exit code is 0.
- [ ] **Step 3:** Run `infrastructure/backup/backup.sh`, then `restore-test.sh`. Expected: exit 0. Record the timings in `docs/runbooks/restore.md`.
- [ ] **Step 4:** Push to a private GitHub repo **only if the user asks**. Otherwise validate the workflow syntax locally (`npx --yes @action-validator/cli .github/workflows/ci.yml` or equivalent).
- [ ] **Step 5:** Commit: `ci: production images, ci workflow, backup and restore scripts`.

---

## Phase 2 acceptance (from spec 13)

- Login, logout, refresh and MFA work. Routes are role-gated.
- The route×role permission matrix test passes.
- Audit entries exist for auth and role changes, and the hash-chain verifier passes.
- The app runs via production compose with health checks green.
- One backup and restore test has passed locally.
- `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` are all green.
