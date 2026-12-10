# Phase 2 — deferred follow-ups

Non-blocking items found by the per-task and final reviews of the
`phase-2-foundation` branch. Copied from the build ledger before it was
deleted. Some may already be resolved by later tasks; check before acting.

Items marked **Resolved in Phase 3** were fixed on the `phase-3-employees` branch (Task 1 is
commit 8e9345b; the web test timeout landed with Task 10, f9e2e74).

## Fix before the first real payroll job / employee PII
- **Resolved in Phase 3 (Task 1):** Jobs: failJob on every attempt + pg-boss retries can flip FAILED->RUNNING (use retryLimit or failJob on last retry); batch handler skips failJob for remaining jobs; API server doesn't setBoss yet. Now: per-queue retry options, retrying jobs are marked "retrying" and only the last attempt fails the job, each job in a batch is settled on its own (`runEachJob`), and the API server creates, starts and sets the boss before it listens.
- **Resolved in Phase 3 (Task 1):** Audit: employer numbers (SSS/PhilHealth/Pag-IBIG) are masked in audit before/after; the redactor regex `tin` over-redacts (setting/routing/meeting). Replace with a per-field allowlist when employee PII lands. Now: a per-field redactor (exact keys plus `*_enc`/`*_hash`/secret suffixes); employer numbers and `*Last4` are visible, employee gov IDs and bank numbers stay masked.
- **Resolved in Phase 3 (Task 1):** Audit: add UNIQUE index on audit_logs.prev_hash (fork defense). Now: migration 0010.

## Security hardening
- TOTP has no replay protection (same code reusable within the ±1 window).
- Voluntary MFA enrollment from a FULL session needs no re-auth.
- cv_mfa JWT stays valid 5 min after verify-login (stateless).
- Refresh grace cache is in-memory: single API process only.
- `lockIfExhausted` failure is swallowed silently in withReservation; log at warn.
- Unknown-email login timing gap (dummy hash computed lazily; compute at init).
- Migrate container still holds JWT_SECRET / DATA_ENCRYPTION_KEY (env.ts validates on import).
- CSP style-src keeps 'unsafe-inline'; nginx master runs as root; base images not digest-pinned.
- Disable/enable and role removal aren't checked against actor permissions (safe while only SUPER_ADMIN holds them).

## Cleanup
- `POST /users` still returns `activationToken` beside `activationLink`; make tests parse the link and drop it.
- create-admin CLI: unknown flag / concurrent duplicate surface as stack traces, not usage exit 2.
- Web tests: asyncUtilTimeout 5000 equals Vitest testTimeout; raise web testTimeout (~15000) or lower asyncUtilTimeout; RouteErrorPage test uses vi.waitFor (1 s default). **Partly resolved in Phase 3 (Task 10):** web `testTimeout` is 15000; the RouteErrorPage `vi.waitFor` default is unchanged.
- RouteErrorPage: willReload decided once per mount; sessionStorage.setItem not try/caught.
- docs/runbooks/restore.md "Recorded timings" row shows /readyz on 8080 (now a 301).
- Plan line 316 still says activationToken is non-production only.
- DATABASE_URL_TEST* required in all envs; /readyz has no query timeout; pino redaction paths shallow.
- docsRoutes regenerates the OpenAPI spec per createApp (memoise); Swagger try-it-out needs manual CSRF.
- Seed guards only NODE_ENV (no localhost allowlist).
- Backup retention counts files, not days; restore doesn't compare row counts. (Phase 3 added the encrypted file store archive and its count check; these two points still stand.)
- Web: icon-only sidebar at 768-1279px not enforced; theme flash before mount.
- CI workflow has never been linted locally (validator was blocked); first CI run is the check.
