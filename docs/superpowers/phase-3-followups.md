# Phase 3 — deferred follow-ups

Non-blocking items found by the per-task reviews of the `phase-3-employees` branch, copied from
the build ledger before it was deleted. This file is the only lasting record of them. Each line
names the task that found it. Some may have been fixed by a later task; check before acting.

Phase 3 also resolved several Phase 2 follow-ups; see `phase-2-followups.md`.

## Must triage before payroll / PII

The reviews asked for these to be looked at before real employee data or payroll runs on the
system. Each one can lose data, leak personal data, or fail a request in a way users will hit.

- **Import commit can deadlock with a manual edit (Task 9).** A commit chunk takes the audit lock
  and then locks employees; a manual edit locks the employee and then the audit log. Postgres
  breaks the deadlock with error `40P01`, which is not mapped, so the user gets a 500. Fix: lock
  the chunk's employees in id order first (or use smaller chunks), and map `40P01` to a
  retryable error.
- **Import commit does not re-check org records (Task 9).** A branch, department or position
  archived between validation and commit is still assigned to employees.
- **Old import error reports are never deleted (Tasks 8 and 9).** When a batch is re-mapped,
  cancelled, or its validation report is replaced at commit, the previous error report file stays
  in storage. These reports contain full government IDs, so this is a personal-data retention
  issue.
- **Empty Salary Effective Date can pass preview and fail commit (Task 9).** With the Effective
  Date column mapped but empty and a future-dated latest salary row, the preview says VALID and
  the commit fails with `EFFECTIVE_DATE_CONFLICT`.
- **Document upload can delete a committed document's file (Task 6).** After the upload
  transaction commits, the service re-reads the row inside the same `try` that deletes the blob
  on error. A database error on that re-read deletes the file of a document that was saved.
- **File scan leaks a file handle (Task 5).** When the scanner rejects without reading the stream,
  the stream is never closed.
- **A missing blob gives a raw 500 (Task 5).** `openForDownload` lets `ENOENT` through. Employee
  document downloads now map it to `409 FILE_NOT_AVAILABLE` (Task 6); check every other caller,
  such as the import error report download.
- **Batches are not scoped per uploader (Task 8 note).** Anyone with `employee:import` can read
  every batch, including its rows. The spec does not require scoping; HR may ask for it.
- **Salary and bank edits are gated on the wrong permission in the web app (Task 11).** The
  editors show for `employee:read:sensitive`, but the API needs `employee:update`. Only custom
  roles are affected today.
- **Unchanged-value shortcut (Task 4).** A change that repeats the current values returns
  "unchanged" before anything else. This swallows a reason-only correction, and for custom roles
  without `employee:read:sensitive` it can be used to probe someone's pay (try a value, see if it
  is "unchanged").
- **Retried scan or job progress may be stale (Task 1).** `markRetrying` leaves the previous
  progress value in place.
- **Dates show the previous day before 08:00 Manila (Task 11).** The web app takes UTC
  timestamps with `.slice(0, 10)`.
- **Plain download links bypass the session refresh (Task 11).** A `<a download>` link with an
  expired access token saves the error JSON as the file instead of refreshing and retrying.
- **Employee documents list shows scan status (Task 6).** `/me/documents` lists files that are
  INFECTED or still scanning, and shows that status to the employee.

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
  timeout, not a total one (document it); `uploaded_by` has no index; migration 0015's CHECK embeds
  the live `DOCUMENT_CATEGORIES` list (freeze the list in the migration); no RED evidence was
  recorded.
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
- Task 9: the retry test crashes only between chunks and does not count audit rows; untested
  paths: the gov-ID race, `markCommitFailed`, create-only with an existing employee.

### Web

- Task 10: nav items were added before their routes; test gaps (edit, `VERSION_CONFLICT`, show
  archived, other org kinds, tabs); tabs have no `TabsContent` (no `aria-controls`); Prettier
  reflow and shadcn style drift; an unresolved department id shows "…" forever; the Reload path is
  untested.
- Task 11: no tests for INFECTED or ERROR documents or for the upload request; unused exports.
- Task 12: tests do not cover polling stop, a failed validate, a double click, or the Import
  button being visible for HR; "None" samples after a refresh; the review checkbox is required even
  with no warnings; `revokeObjectURL` runs immediately and test globals are not restored; double
  validate click; the Auto-detected badge does not update; Review tabs have no tab panel; hook
  tests use fixed 150/300 ms waits; `polls == 5` is tied to the query library's retry behaviour;
  an intermittent first-test timeout on OrgPage/EmployeesPage under a full parallel run (seen
  twice by implementers, never in five controller runs).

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
  deferred. Uploads now delete the blob on failure; see the Task 6 item above for the remaining
  case.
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
