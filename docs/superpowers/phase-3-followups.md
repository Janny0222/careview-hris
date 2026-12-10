# Phase 3 — deferred follow-ups

Non-blocking items found by the per-task reviews of the `phase-3-employees` branch, copied from
the build ledger before it was deleted. This file is the only lasting record of them. Each line
names the task that found it. Some may have been fixed by a later task; check before acting.

Phase 3 also resolved several Phase 2 follow-ups; see `phase-2-followups.md`.

## Must triage before payroll / PII

The reviews asked for these to be looked at before real employee data or payroll runs on the
system. Each one can lose data, leak personal data, or fail a request in a way users will hit.

- **Old import error reports are never deleted (Tasks 8 and 9).** When a batch is re-mapped,
  cancelled, or its validation report is replaced at commit, the previous error report file stays
  in storage. These reports contain full government IDs, so this is a personal-data retention
  issue. Controller ruling (final review): deferred to the post-MVP purge job. The `files` row
  keeps `retention_until` = upload + 2 years like the source upload (which holds a superset of
  the same data), so the purge job can find it; until then the PII stays on disk.
- **Empty Salary Effective Date can pass preview and fail commit (Task 9).** With the Effective
  Date column mapped but empty and a future-dated latest salary row, the preview says VALID and
  the commit fails with `EFFECTIVE_DATE_CONFLICT`.
- **Batches are not scoped per uploader (Task 8 note).** Anyone with `employee:import` can read
  every batch, its rows and its error report (full gov IDs, salaries). Controller ruling (final
  review): kept, since the spec does not scope per uploader, but every error-report download is
  audited (`import.error_report_downloaded`). HR may still ask for per-uploader scoping. Related:
  `/jobs/:id` is "creator or `job:read`", so a second importer without `job:read` who resumes a
  colleague's batch cannot read its progress (only SUPER_ADMIN holds `employee:import` today).
- **Unchanged-value shortcut (Task 4).** A change that repeats the current values returns
  "unchanged" before anything else. This swallows a reason-only correction, and for custom roles
  without `employee:read:sensitive` it can be used to probe someone's pay (try a value, see if it
  is "unchanged").
- **Retried scan or job progress may be stale (Task 1).** `markRetrying` leaves the previous
  progress value in place.
- **Employee documents list shows scan status (Task 6).** `/me/documents` lists files that are
  INFECTED or still scanning, and shows that status to the employee.
- **Imported new hires with a later Salary Effective Date have no earlier salary (final-review
  ruling).** A blank Salary Effective Date starts the salary at Date Hired; an earlier one is
  `SALARY_BEFORE_HIRE` (INVALID); a later one is allowed, because for legacy staff only the
  current pay is known. Such an employee has employment and status history from the hire date but
  no salary row before the Salary Effective Date. Payroll back-computations for that gap (Phase 6)
  must treat it as unknown pay, not zero.
- **CI needs clamd for e2e (final review).** The `ci` job now runs a `clamav/clamav:1.5.5`
  service (health via `clamdcheck.sh`, ~10 min allowance), because e2e scans a real upload.
  Every CI run waits for clamd's signature download (2 to 5 min) before its steps start. If that
  becomes a problem, start clamd only for the push-to-main e2e step instead of as a service.
- **The import job reports may be overwritten after a pg-boss expiry (final review I8).** The
  employee-import queue now expires jobs after 2 h (a 50,000-row commit was extrapolated at about
  21 min from a measured 5,000-row run). If a commit still outlives the expiry, the retry finds
  the batch COMPLETED and `completeJob` stores an all-zero result over the progress row; the data
  stays correct. Fix: return the stored `stats.committed` on that path, or heartbeat.
- **An import commit can still deadlock with an org-record edit (final re-review).** A commit
  chunk takes the audit lock first. Its inserts then need a share lock on the branch or department
  row, while an org edit locks that row (`organization.repository.ts:92`) and waits for the audit
  lock. Postgres aborts one side: the org edit gets a retryable 409 `CONCURRENT_UPDATE`, or the job
  retries the chunk. No data is lost. Full fix: take the audit lock last in the chunk. Waits on the
  gov-ID unique index are similar.

## Cleanup

### API

- Task 1: server `close()` should use try/finally; the fork test should assert the constraint
  name; test queues are not deleted after tests; backticks in the `run-job` doc comment; the API's
  `boss.start()` also runs pg-boss maintenance (consider `supervise: false` there).
- Task 2: department parent cycles longer than one hop are not detected; records can reference
  archived parents, and archived rows can be PATCHed; `orgParamsSchema` is unused; test gaps
  (the `q` filter, self-parent 400, PATCH 403, double archive 409, cost center and employment type
  audit types).
- Task 3: migration 0013 nulls `users.employee_id` without an audit row (the brief required it);
  a TRUNCATE CASCADE comment; a duplicate unique constraint in the model.
- Task 4: every later employment row is labelled TRANSFER; no test for a second bank account
  change; `employee.numberPattern` is checked on create only; `resolveRef` was unused at the time.
- Task 5: no unit test for a garbage `parseClamdReply` reply; the clamd timeout is an idle
  timeout, not a total one (document it); `uploaded_by` has no index; no RED evidence was recorded.
- Task 6: the IDOR sweep accepts 403 or 404 and does not assert that nothing was written;
  `cleanFileName` truncates before the extension check; the archive reason minimum is 1 character
  where other reasons need 10.
- Task 7: `parseEmployeeNoCell` should reject 7.5, negatives and numbers ≥ 1e21 as
  INVALID_FORMAT; `parseMoney` accepts `1e5`; `buildErrorReport` cells are typed `unknown[]` (a
  symbol could leak through); the money helpers live in `payroll-engine` (consider a shared
  package); verified zip entries are held and copied in memory (peak about 2–3 × 100 MiB).
- Task 8: a batch can stay in VALIDATING if the job dies; a changed date hired is ignored
  silently; missing tests (double validate, failure mid-validation); a mapping profile is not
  checked against the header width; the `INVALID_STATE` code is also used with 422 elsewhere;
  test teardown does not use `resetSettings`; `imports.service.ts` is about 840 lines; three to
  four queries per update row.
- Task 9: the retry test crashes only between chunks (no mid-chunk crash); untested paths: the
  gov-ID race, `markCommitFailed`, create-only with an existing employee.

### Web

- Task 10: nav items were added before their routes; test gaps (edit, `VERSION_CONFLICT`, show
  archived, other org kinds, tabs); tabs have no `TabsContent` (no `aria-controls`); Prettier
  reflow and shadcn style drift; an unresolved department id shows "…" forever; the Reload path is
  untested.
- Task 11: no tests for INFECTED or ERROR documents or for the upload request; unused exports.
- Task 11 (corrected in the final review): salary and bank editors are not over-exposed. The
  Compensation tab mounts only with `employee:read:sensitive`, and its edit buttons also need
  `employee:update`. The residue is the opposite case: a custom role with `employee:update` but
  without `read:sensitive` cannot set salary or bank details in the UI (a missing affordance, not
  an exposure). No default role is affected.
- Task 12: tests do not cover polling stop, a failed validate, a double click, or the Import
  button being visible for HR; "None" samples after a refresh; the review checkbox is required even
  with no warnings; test globals (`URL.createObjectURL`) are not restored; double validate click; the Auto-detected badge does not update; Review tabs have no tab panel; hook
  tests use fixed 150/300 ms waits; `polls == 5` is tied to the query library's retry behaviour.

### Demo data, e2e and backups (Task 13)

- The e2e run signs in eight times in about a minute, against a login limit of 10 per minute per
  IP. A new spec should reuse a signed-in page (`e2e/utils/auth.ts`, `signedInPage`) rather than
  sign in again.
- The demo seed links `employee@demo.careview.test` to D0001 with a direct update, without an
  audit row (like the rest of the Phase 2 user seeding). Org records, employees and the document
  go through the audited services.
- The demo seed imports the fixture contract from `apps/api/tests/fixtures`, so the seeder (in
  `src`) depends on a test file. Move the contract to `src` or a package if the seed is ever built.
- The file store restore step in `docs/runbooks/restore.md` was written but not run end to end;
  `restore.sh` restores the database only.
- `pnpm e2e` starts its own worker. A worker you already run with `pnpm dev:worker` (without
  `CLAMAV_HOST`) competes for the same scan jobs and can fail them.

## Resolved in final review

Fixed in the final-review fix wave (see `.superpowers/sdd/2026-12-09-phase-3-employees/final-fix-report.md`
while it exists).

- **Import commit deadlock with a manual edit (Task 9).** A commit chunk now locks its existing
  employees in id order before its first audited write, and the default commit chunk is 50 rows
  (was 500) so the audit lock is held briefly. Covered by a test that runs a manual salary change
  against a chunk on the same employee and counts the audit rows.
- **`40P01` / `40001` gave a 500.** They now map to `409 CONCURRENT_UPDATE` ("Another change was
  saved at the same time. Please retry.").
- **Import commit did not re-check org records (Task 9).** Archived since validation: the row fails
  with `UNKNOWN_REFERENCE` on the field, and the chunk continues.
- **Document upload could delete a committed document's file (Task 6).** The post-commit re-read
  is outside the cleanup `try`.
- **File scan leaked a file handle (Task 5).** The blob stream is destroyed in a `finally`.
- **A missing blob gave a raw 500 (Task 5).** The import error report download now maps it to
  `409 FILE_NOT_AVAILABLE` too, and audits every download (doc 10 §5).
- **Migration CHECKs embedded live constants (Task 5).** 0013, 0015 and 0016 use frozen lists.
- **Import salary start disagreed with the manual create (final review).** See the ruling item
  above (`SALARY_BEFORE_HIRE`).
- **Import job expiry (final review).** `expireInSeconds` 2 h on the employee-import queue.
- **PII JSON was cacheable (final review).** Every `/api/v1` response is `Cache-Control: no-store`.
- **Dates showed the previous day before 08:00 Manila (Task 11).** `formatManilaDate` for
  timestamps; no `.slice(0, 10)` on a timestamp is left in the web app.
- **Plain download links bypassed the session refresh (Task 11).** Every download goes through
  the shared `components/app/DownloadLink`, and the API client now reads the error code of a blob
  (download) response, so an expired session on a download refreshes and retries. The object URL
  is revoked after a delay (Task 12).
- **OrgPage/EmployeesPage cold-start flake (Tasks 12 and 13).** It failed 2 of 3 full runs in
  Task 13. Root cause: the first lazy-route transform was paid inside a 5 s `findBy`. Page tests
  now preload their lazy page modules (`preloadPages` in `src/test/render.tsx`).
- **Prod worker hard-depended on a healthy clamav.** It now depends on `service_started`; the
  runbook has a ClamAV section (RAM, outbound HTTPS, slow first start, behaviour when down).
- **Restore runbook** line continuations restored, stale "Start stack 25 s" row annotated
  (Task 13).

## Carried between tasks (for the record)

Review findings handed to a later task during the build. Each was in that task's brief; the
status is from a quick check of the code at the end of Phase 3.

- Task 1 → 3: the audit redactor must cover blind-index columns. Done: they are named `*_hash`,
  which the redactor masks.
- Task 2 → 4: `employee.numberPattern` must compile on its own so `a)|(b` cannot escape the
  anchors. Done (the pattern is compiled alone before it is wrapped in `^(?:…)$`).
- Task 2 → 8/9: resolving an org record by name is ambiguous; imports must flag `AMBIGUOUS_REF`.
  Done (`resolveRefStrict`).
- Task 3 → 4: the users FK mapping should check the constraint name; FK indexes on history
  tables; audit tests must assert `*_hash` and `*_enc` are masked end to end. Done (migration
  0014, `users_employee_id_fk`).
- Task 5 → 6/8: an orphan blob is left when the caller's transaction rolls back; multer was
  deferred. Done: uploads delete the blob on failure (and, since the final review, never after
  the commit), and multer 2 handles uploads (`apps/api/src/middleware/upload.ts`).
- Task 7 → 8: delete `resolveRef` or make it delegate; the cp1252 upload message; ExcelJS CPU
  denial of service on NUL/control-byte XML. Done (control bytes are rejected before ExcelJS).
- Ruling → 9: a dated group whose value is unchanged skips the effective-date check, and the
  commit builds each dated group from the latest row plus the row's values. Done in Task 9.
- Task 11 → 13: the real upload → ClamAV → CLEAN → download path was never exercised. Done:
  `e2e/employees.spec.ts` uploads a synthetic PDF, waits for the real worker and clamd to mark it
  CLEAN, and downloads the same bytes.

## Open with HR (non-blocking)

- Questionnaire 2.2: the employee number format (`employee.numberPattern` and the pad length).
- 2.6: whether `sex` / `civil_status` are needed (a later migration).
- Doc 06 §7: 201 file retention (`retention_until`).
- 2.7: the masterlist columns (can become a saved mapping profile).
