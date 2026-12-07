# D. Technology Evaluation — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval**

## 1. Database: MongoDB + Mongoose vs PostgreSQL + Sequelize

Payroll is a **ledger problem**: money must add up exactly, every number must reference the rule and rate used, approved results must never change, and reporting is heavy on joins and aggregations (by department, branch, cost center, period, contribution type).

| Criterion | MongoDB + Mongoose | PostgreSQL + Sequelize | Edge |
|---|---|---|---|
| **Exact money arithmetic in storage** | `Decimal128` exists but is awkward in Mongoose/JS (needs manual conversion everywhere; aggregation math is easy to get wrong) | `NUMERIC(14,2)` is exact; Sequelize returns `DECIMAL` as **string**, which goes straight into Decimal.js with no float in between | **PostgreSQL** |
| **Transactions** | Multi-document ACID needs a replica set; works, but every write path must remember to pass the session | ACID by default; `SELECT … FOR UPDATE`, advisory locks, serializable isolation available | **PostgreSQL** |
| **Referential integrity** | Not enforced; orphaned refs (e.g. payroll line → deleted employee) must be prevented in app code | Foreign keys, `ON DELETE RESTRICT`, unique & check constraints enforced by the database itself | **PostgreSQL** |
| **Duplicate prevention** | Unique indexes yes; compound/partial uniqueness possible but less expressive | Unique + partial unique indexes + **exclusion constraints** (e.g. no overlapping effective-date ranges for one employee's salary) | **PostgreSQL** |
| **Effective-dated / temporal data** | Manual | `daterange` + `EXCLUDE USING gist` guarantees no overlapping salary/schedule periods | **PostgreSQL** |
| **Reporting** | Aggregation pipelines; joins via `$lookup` are verbose and slower at scale | SQL joins, window functions, `GROUP BY ROLLUP` — exactly what payroll registers and government summaries need; any BI tool can connect | **PostgreSQL** |
| **Flexible / semi-structured data** | Native | `JSONB` covers it (calculation snapshots, import row payloads, audit before/after) | Tie |
| **Schema evolution** | Schemaless — fast early, but drift is invisible | Explicit migrations — slower to change, but every change is reviewed and versioned | PostgreSQL (for an audited system, explicit is a feature) |
| **Background jobs** | Agenda (Mongo-backed) | pg-boss (Postgres-backed) — jobs can be enqueued **in the same transaction** as the business write (no "saved but job never queued" gap) | **PostgreSQL** |
| **Audit / tamper evidence** | Possible in app | Possible in app, plus DB triggers and `REVOKE UPDATE, DELETE` on audit tables for the app role | **PostgreSQL** |
| **Ops & backup** | `mongodump`, Atlas | `pg_dump`, WAL archiving / point-in-time recovery, mature tooling (pgBackRest) | PostgreSQL |
| **Team familiarity** | You know it | You know it | Tie |
| **Speed of early prototyping** | Faster | Slightly slower | MongoDB |

### Recommendation: **PostgreSQL 18 + Sequelize v6** ✅

This matches the stack you already chose. MongoDB's only real advantage here is prototyping speed, which matters least in a system whose main risk is a wrong peso. PostgreSQL makes the database itself refuse bad data (overlapping salary periods, duplicate payroll records, orphaned lines, non-positive amounts where they make no sense) instead of trusting every code path to remember.

**Sequelize usage rules (so the ORM doesn't weaken the guarantees):**
1. **Schema comes from migrations, never `sync()`** — migrations run via Umzug/sequelize-cli; raw SQL inside migrations for things Sequelize can't express (exclusion constraints, partial indexes, triggers, `REVOKE`).
2. **Money columns are `DECIMAL(14,2)`** (rates `DECIMAL(12,6)`), read as strings, converted to `Decimal` at the repository boundary, never `parseFloat`.
3. **All multi-row financial writes use managed transactions** (`sequelize.transaction(async t => …)`) with explicit row locks or advisory locks where needed.
4. **The payroll engine never imports Sequelize** — repositories hand it plain typed objects.
5. Typed models with Sequelize's TypeScript support (`InferAttributes`/`InferCreationAttributes`), no decorators library needed.

> Honest trade-off: Sequelize v6's TypeScript ergonomics are weaker than newer ORMs, and complex reports will be written as raw SQL anyway. It is a mature, stable choice and it's what you picked — I'm keeping it. Revisit only if typing pain becomes real during Phase 2.

## 2. Final recommended stack

### Frontend (`apps/web`)
| Concern | Choice | Why |
|---|---|---|
| Framework | React 19 + Vite + TypeScript | Your stack; fast dev server; SPA is right for an internal authenticated app (no SEO need) |
| Styling / UI | Tailwind CSS + shadcn/ui + Lucide | Owned component code (no paid kit), accessible Radix primitives |
| Motion | Motion (Framer Motion) | Page/drawer/modal transitions, KPI counters; respects reduced motion |
| Routing | React Router | Role-gated route trees |
| Server state | TanStack Query | Caching, polling job progress, invalidation after mutations |
| Client state | Zustand | UI-only state (sidebar, theme, wizard steps). **No server data in Zustand.** |
| Tables | TanStack Table | Server-side pagination/sort/filter, column visibility |
| Forms | React Hook Form + Zod | Shared validation schemas from `packages/validation` |
| HTTP | Axios | Interceptor for silent refresh-token rotation, CSRF header |
| Charts | Recharts (lazy-loaded) | Dashboards only |
| Dates | date-fns + date-fns-tz | Asia/Manila handling |
| 3D | **Skipped for MVP** | Optional decoration only; not worth the bundle weight at launch |

### Backend (`apps/api`)
| Concern | Choice | Why |
|---|---|---|
| Runtime | Node.js 24 LTS (matches dev machine; pinned `>=24 <27`) + Express 5 + TypeScript | Your stack; Express 5 handles async errors natively |
| DB | PostgreSQL 18 + Sequelize v6 | See above |
| Validation | Zod (shared schemas) | Same rules on client and server |
| Auth | Short-lived JWT access token + rotating opaque refresh token, both HttpOnly `Secure` `SameSite=Strict` cookies; sessions table for revocation | Revocable, no tokens in localStorage |
| Password hashing | Argon2id | Current best practice |
| MFA | TOTP (otplib) | Free, works with any authenticator app |
| Money | Decimal.js | Exact decimal math, explicit rounding modes |
| Jobs | **pg-boss** | Postgres-backed: persistence, retries, singleton keys (one payroll computation per period), cron schedules, no extra Redis to run and back up |
| Excel | ExcelJS (streaming reader for large files) | Reads values, never executes formulas/macros |
| CSV | csv-parse | Streaming |
| PDF | PDFKit | Deterministic server-side payslip rendering |
| Email (optional) | Nodemailer | Notifications only — never salary data |
| Logging | Pino (with redaction paths) | Fast structured JSON logs; secrets/IDs redacted |
| API docs | OpenAPI generated from Zod (zod-to-openapi) + Swagger UI (non-prod only) | Docs can't drift from validation |
| Security middleware | Helmet, express-rate-limit, CORS allow-list, CSRF double-submit token | |
| File storage | Local private volume (internal server) or S3-compatible private bucket (cloud) behind a storage interface | Swappable without code changes |

### Shared packages
| Package | Contents | Used by |
|---|---|---|
| `packages/shared` | Types, enums (statuses, roles), permission keys, date/money formatting helpers | web + api |
| `packages/validation` | Zod schemas for request bodies | web + api |
| `packages/payroll-engine` | Pure TypeScript payroll + attendance computation, Decimal.js, **zero I/O** | **api only** (never bundled into web) |
| `packages/ui` | Deferred — keep shadcn components inside `apps/web` until a second frontend exists | — |

### Testing
Vitest (unit, engine golden tests) · Supertest (API integration against a real Postgres in Docker) · React Testing Library · Playwright (E2E for the four role journeys).

### Infrastructure
pnpm workspaces · Docker + Docker Compose · Nginx (TLS termination, static web, reverse proxy) · GitHub (private repo) + GitHub Actions (lint, typecheck, test, build images) · Separate dev / staging / production environments.

## 3. What changed vs the master prompt

| Master prompt said | This plan | Reason |
|---|---|---|
| MongoDB + Mongoose | PostgreSQL + Sequelize | Already your choice in the stack image; justified above |
| Agenda | pg-boss | Agenda needs MongoDB |
| Optional Three.js/R3F | Deferred | Bundle size, no payroll value |
| `packages/ui` | Deferred | Avoid premature abstraction |
| Project name PeopleCore | **Careview HRIS** | Your instruction |
