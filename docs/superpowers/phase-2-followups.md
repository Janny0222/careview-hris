# Phase 2 — deferred follow-ups

Non-blocking items found by the per-task and final reviews of the
`phase-2-foundation` branch. Copied from the build ledger before it was
deleted. Some may already be resolved by later tasks; check before acting.

## Fix before the first real payroll job / employee PII
- Jobs: failJob on every attempt + pg-boss retries can flip FAILED->RUNNING (use retryLimit or failJob on last retry); batch handler skips failJob for remaining jobs; API server doesn't setBoss yet.
- Audit: employer numbers (SSS/PhilHealth/Pag-IBIG) are masked in audit before/after; the redactor regex `tin` over-redacts (setting/routing/meeting). Replace with a per-field allowlist when employee PII lands.
- Audit: add UNIQUE index on audit_logs.prev_hash (fork defense).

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
- Web tests: asyncUtilTimeout 5000 equals Vitest testTimeout; raise web testTimeout (~15000) or lower asyncUtilTimeout; RouteErrorPage test uses vi.waitFor (1 s default).
- RouteErrorPage: willReload decided once per mount; sessionStorage.setItem not try/caught.
- docs/runbooks/restore.md "Recorded timings" row shows /readyz on 8080 (now a 301).
- Plan line 316 still says activationToken is non-production only.
- DATABASE_URL_TEST* required in all envs; /readyz has no query timeout; pino redaction paths shallow.
- docsRoutes regenerates the OpenAPI spec per createApp (memoise); Swagger try-it-out needs manual CSRF.
- Seed guards only NODE_ENV (no localhost allowlist).
- Backup retention counts files, not days; restore doesn't compare row counts.
- Web: icon-only sidebar at 768-1279px not enforced; theme flash before mount.
- CI workflow has never been linted locally (validator was blocked); first CI run is the check.
