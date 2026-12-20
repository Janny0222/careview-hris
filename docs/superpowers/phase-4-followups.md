# Phase 4 — deferred follow-ups

Non-blocking items, carries and open questions recorded by the per-task reviews of the
`phase-4-attendance` branch, copied from the build ledger (`progress.md`). This file is the input
for the final whole-branch review and the lasting record afterwards. Each line names the task
that raised it. Some may have been fixed by a later task or round; check the code before acting.
Items are given as the ledger recorded them, grouped by task.

## Final review fix wave (2026-12-18)

The final whole-branch review (`.superpowers/sdd/2026-12-10-phase-4-attendance/final-review.md`)
returned "With fixes". This wave fixed:

- **I1 (fixed, 2e4d381).** ND under a declared paid break: logged gaps are now on the clock for ND
  as they are for worked time, also when nothing is deducted. Probe: worked 540, ND 480.
- **I2 (fixed, d1e5bb3).** Single-day writes left D-1 / D+1 stale. Resolutions, voids and unvoids
  (including the `lockLogDay` fallback), correction approval and manual entry recompute
  [D-1, D+1] in their transaction (neighbours only where a record exists; locked dates skipped).
  DTR commit and relink enqueue a day each side (existing records only); recompute windows
  (overrides, assignments, holidays, policies, employment) widen by a day each side.
- **I3 (fixed, 2e4d381).** Untyped logs in a night shift's OT tail that a rest-day window also
  claims are flagged `AMBIGUOUS_ATTRIBUTION` (PENDING_REVIEW, own discrepancy kind, migration
  0025 extends the flags CHECK) instead of silently counting as OT. Cost: a real untyped OT
  punch past end + tolerance before a rest day (or an unscheduled day) now needs a resolution.
- **I4 (fixed, 2e4d381). Deviation from the plan's metric rule.** `ot_candidate_min` is the sum
  of paired worked time after the shift end, not "last OUT - shift end" as the plan's metric rule
  says (ruling: a payroll user expects only worked time). The plan text was not amended; this
  entry records the difference. G16/G17 are unchanged (single pair).
- **I5 (fixed, f4f83e2).** An archived or separated employee's logs are accepted up to the last
  active day (plus the existing overnight next-day tolerance) and refused after: DTR validation,
  relink, manual entry and correction approval (`409 EMPLOYEE_SEPARATED`). The "effective date"
  is the RESIGNED/TERMINATED status start, i.e. the first day not active for processing.
- **M2 (fixed, 2e4d381).** `MARK_ABSENT` / `EXCUSED` contradicted by paired logs stored after
  the resolution keep the day PENDING_REVIEW and in the queue. A resolution set on a day that was
  already present stays OK (ruling F22).
- **M3 (fixed, runbook).** `docs/runbooks/attendance.md` section 3 no longer claims a second
  person for the seeded DRAFT pay rule (`created_by` NULL, no editors). Code unchanged (Phase 6).
- **M6 (fixed, a1bc8a3).** `waitForLockWait` counts only the intended lock waits; a
  relink-under-lock test was added.
- **M9 (fixed).** This file: the stale "This cutoff" entry is removed (fixed by f1e7972) and the
  fixed items are marked.
- `ATTENDANCE_ENGINE_VERSION` is 2 (2e4d381): unlocked records recompute on the next Process range
  or period approval.

Still follow-ups after the final review (summarised from its wording):

- **M1.** Declared vs undeclared paid break disagree on worked minutes: logged gaps under a paid
  break count as worked with a declared break (Format B) but not without one (Format A); probe
  540 vs 510. Both follow the ruling; regular minutes are unaffected. HR questionnaire 3.6.
- **M4.** Format A `PERIOD_LOCKED` uses the log's calendar date: an overnight OUT on a locked D
  whose shift D-1 is still open is refused. Only when periods are approved out of order; document
  it or check the attributed work date.
- **M5.** The separated next-day tolerance has no time bound (a 23:00 log the day after the last
  overnight shift is accepted silently, as a stray). Bound it at shift end plus OT tail.
- **M7.** Web flake root cause still unaddressed (`apps/web/vitest.config.ts` /
  `src/test/setup.ts` unchanged on the branch; e.g. `CompanySettingsPage` TIN).
- **M8.** A second approval request silently reuses the queued job's options; a stale approval
  job processes the whole period before checking status.
- **M10.** The 960-minute expected cap blocks declaring a 24-hour duty, and OT inside the
  scheduled span is not modelled: an HR policy question for Phase 5.
- **Nav label.** The "Administration" nav group (Task 12 ruling) still differs from doc 09
  "Settings"; cosmetic.

Residuals from the fix-wave re-review (`final-rereview.md`, all Minor):

- **I3 breadth.** The `AMBIGUOUS_ATTRIBUTION` rule is not limited to night shifts: a rest-day
  window starts at D-1 20:00 and unscheduled days count as rest days, so an ordinary 08-17 shift
  before a rest day with an untyped OUT at 22:00 goes to review. Safe direction (review, not
  silent pay). If the queue is too noisy, restrict to shifts that cross midnight.
- **I3 within tolerance.** Rest-day work that starts inside the night shift's end + tolerance
  still counts silently as OT (probe: 22:00-07:00 shift, rest day next, untyped 21:58 / 07:01 /
  08:00 / 11:00 → status OK, OT candidate 181). Refinement: also flag an untyped pair that starts
  after the shift end inside a rest-day window.
- **M2 detection by `created_at`.** "Stored after the resolution" compares
  `raw_attendance_logs.created_at`, so logs relinked after the resolution (relink keeps
  `created_at`) or committed by a transaction that began before it do not reopen the day. Compare
  against link time or treat relinked logs as new.

## Items the ledger marked "must fix"

- **Task 3 (fixed in the final wave, I1, 2e4d381; underpaid ND).** Declared paid break with deducted 0 and
  logged gaps: ND excludes the gaps (`process-day.ts:197`). Merge gaps whenever a declared break
  is present.

## Items the ledger marked for the final review

- **Task 2 ruling (re-checked: I3, fixed 2e4d381).** A rest-day log within tolerance after a night shift's end (e.g. 09:00 after
  07:00 end) attributes to the night shift (tolerance-based attribution per doc 05 section 6).
  Such logs make the night shift odd/odd-pair, so PENDING_REVIEW, never silent. Cost: a real early
  rest-day punch needs a human resolution. Final review to re-check.
- **Task 8.** Separated next-day tolerance not time-bounded; shared `plusYears` Feb 29 to Feb 28
  (1 day shorter retention for employee imports); no-policy preview test order-dependent;
  archived employee's pre-separation logs rejected (doc 08 section 5 rejects only after
  separation; fixed, I5, f4f83e2).
- **Task 10 and Task 11 (fixed, I2, d1e5bb3).** Same defect found twice: `lockLogDay` fallback recomputes only the log
  date (should be [d-1, d]); a correction approval never recomputes D-1. The ledger says the final
  review should fix both.
- **Task 12 ruling.** The existing "Administration" nav group is kept for policies and pay rules
  instead of doc 09 "Settings". The label differs from doc 09 until the final review.

## Minor (deferred), by task

### Task 1

- Unused `btree_gist` line in migration 0018.
- Weak audit before/after assertion.
- No date-string validation in the lock helpers.
- Not RED-first.

### Task 2

- `golden.ts` is exported from the engine's public index.
- Other review minors are in `task-2-review.md`.
- Double shift with typed OUT+IN in the same second at a boundary: both go to the earlier day
  (surfaces as PENDING_REVIEW).

### Task 3

- (See "must fix" above.)

### Task 4

- 960-minute expected-minutes cap limits a 24-hour duty declaration.
- Other minors are in `task-4-review.md`.
- Missing day key makes the resolver throw, so a 500 on the calendar or a failed Task 6 batch
  (legacy data only; validation blocks it).
- Archived employee overrides are still accepted.
- Test fixture restore without `finally`.
- e2e not run between Task 1 and Task 8 (run in Task 9 and 15).

### Task 5

- Activation audit reason embeds both source references (up to 1000 characters): confirm the audit
  reason column length at the final review.

### Task 6

- Lock-wait test counts any ungranted advisory lock (fixed, M6, a1bc8a3).
- Manual entry D+1 and fallback-enqueue untested.
- Fallback-enqueue failure gives a 500 after the logs were saved.

### Task 7

- Datetime timezone-independence test.
- `realDate` duplicated.
- `readers.test` layering.
- Normalize B check is weak.

### Task 8

- (Final-review items above.)

### Task 9

- `alreadyImported` doc comment vs PERIOD_LOCKED recount.
- Bulk relink runs `resolveShifts` over the full candidate range (years).

### Task 10

- Second approval request silently reuses the queued job's options (409 or `alreadyQueued`).
- Residual race on period PATCH/create covering a date (only raw input lands).
- `REVIEW_FLAGS` duplicates the engine review rule.
- `lockLogDay` fallback recomputes only the log date (fixed, I2, d1e5bb3).
- Unvoid supersede check built twice.
- Create matches the dup-key by hand (use `dbCode`/`dbConstraint`).
- Stale approval jobs process the whole period before the status check.
- UNMATCHED_LOG by Manila calendar date (document).
- `waitForLockWait` not filtered to `payroll_periods` (fixed, M6, a1bc8a3).
- No relink-under-lock test (fixed, M6, a1bc8a3).
- No dedupe test.
- Long doc-comment line in `process.service.ts`.

### Task 11

- D-1 never recomputed on correction approval (fixed, I2, d1e5bb3).
- Dates outside employment accepted at filing.
- Unique-index 23505 path untested.
- Reviewer user ids exposed on `/me` responses.
- Evidence noise (web flake, e2e teardown line).
- N2: a requested whole minute never matches a stored scan with seconds (the restated-log skip
  misses it).

### Task 12

- e2e `employees.spec` ClamAV "Ready" 5 s wait flaky.
- `prettier --check` reports 31 pre-existing unformatted web files (same at base).
- Assignments tab N+1 `GET /employees/:id`.
- Web flake not reproduced but its root cause is unaddressed.
- Per-row `GET /employees/:id` needs `employee:read:all` (rows show "Employee" without it).
- Policy field errors mapped by regex on the English message.
- Blank numeric inputs show the zod NaN text.
- Test gaps: editor different from creator, VERSION_CONFLICT UI, PERIOD_LOCKED.
- Submit scaffolding repeated across 8 forms.
- National-holiday check duplicated.
- Disabled Edit uses a `title` tooltip (a11y).
- Retire button unrequested (matches the route, confirm-gated).

### Task 13

- No separate RED runs captured.
- Calendar header name comes from the first record (empty month shows a generic one).
- Un-void and remove-resolution are not in the UI.
- Extra `VoidLogDialog.tsx`.
- Web flake still occasional (`CompanySettingsPage` TIN).
- Sample rows lost when resuming at the Map step.
- Unused `DENSE_ROW` / `MIN_REASON`.
- No e2e for the new pages (Task 15 adds them).
- No per-file RED runs.

### Task 14

- Decision error alert vanishes after an INVALID_STATE/SAME_AUTHOR refetch
  (`CorrectionReviewDialog:418`).
- SAME_AUTHOR pre-check uses `requestedBy` only.
- Skipped restated times are not shown (API follow-up).
- Multipart test regex on the raw body.
- No inbox pager test, no approve/reject VALIDATION_FAILED test.
- Home "Today" tile shows the previous day's record during an overnight shift.
- jsdom navigation warning source untraced.
- Current-period endpoint has no employee-link check (periods are company-wide).
- Overlapping periods resolve to the latest start.
- A period longer than 62 days makes the tile's records query 400 (silent degrade).
- The period query error has no retry.

## Carries recorded in the ledger, by task

- **Task 1, carry to Task 10.** `assertUnlocked` takes no lock; approval must take FOR UPDATE on
  the period row and write paths FOR SHARE (or re-check inside the approval job) so a write cannot
  race approval.
- **Task 3, carry to Task 5.** `attendance_policies.ot_tail_minutes` column, seed 480.
- **Task 4, carry to Task 6.** Define how department/branch target windows expand to employees in
  recompute. Task 6 also wires Phase 3 employment-history changes (department/branch moves, status
  changes) to `recompute.enqueueForWindow` for that employee from the change date.
- **Task 5, carry to Task 6.** `RecomputeWindow` `allEmployees` and BRANCH target scopes; holiday
  move enqueues old and new date; `forRange` returns `{validFrom, validTo, policy}[]` and
  `policyOn()`.
- **Task 6, carry to Task 10.** Approval must serialise with the per-employee advisory lock /
  FOR UPDATE; manual-entry `assertUnlocked` included.
- **Task 6, carry to Tasks 10 and 11.** Take the per-employee advisory lock (`repo.lockEmployees`
  / `processRange`) before touching record rows inside a shared transaction, else deadlock with
  running jobs.
- **Task 6, carry to the final review.** Web suite flakes under full-suite load (5-7 web files,
  testing-library timeouts), seen twice: stabilise web test timeouts.
- **Task 7, carry to Task 15.** Demo seed creates synthetic 0906 (RESIGNED effective 2026-12-10)
  and schedules DTR-DAY/DTR-NIGHT (0905 night).
- **Task 7, carry to Task 8.** Contract readings (unknownEmployee within invalid; blank log type =
  WARNING MISSING_TYPE; 1-based row numbers after the header); fix the generator zip mtime TZ
  dependence and assert EMPLOYEE_SEPARATED / UNKNOWN_EMPLOYEE rows.
- **Task 8, carry to Task 9.** Confirm re-checks the duplicate file; `employee_no_raw` is the
  normalized number; Format B SUMMARY logs `raw.workDate`; void only `payload.supersedes` ids;
  blank Break Minutes means no declared break; commit `singletonKey` differs from `batchId`
  (validate uses `batchId`).
- **Task 8, carry to Tasks 10 and 11.** Manual void reasons must not start with
  "superseded by batch " (reserved).
- **Task 9, carry to Task 10.** Period approval must take a lock that DTR commit and relink also
  take (serialise the locked-date re-check with approval).

## Open for review (recorded when the task was reported)

- **Task 10.** PATCH extending an OPEN period vs the write/approval race; a second approval request
  returns the queued job id and drops its `acceptUnmatched` and reason; UNMATCHED_LOG by calendar
  date misses an overnight OUT on the day after the period end.
- **Task 11.** Recompute window excludes D-1 (fixed, I2, d1e5bb3); a requested time equal to an existing manual/correction log blocks the whole
  approval with 409 LOG_EXISTS (F27).
- **Task 14.** Skipped restated times not exposed by the API; own-request guard via
  `requestedBy` only (409 mapped); multipart test reads the raw body; jsdom navigation noise.

## Rulings that recorded a cost

- Task 3: a rest-day punch within 8 hours after a workday shift ends attributes to that shift
  (surfaces as PENDING_REVIEW).
- Task 3: untyped devices still attribute early rest-day punches to the prior shift
  (PENDING_REVIEW). The final review found an even count went silent; I3 now flags it
  `AMBIGUOUS_ATTRIBUTION`.
- Task 6: backdated reactivation with no records needs a manual Process range.
- Task 10: a brief writer stalls during the approval transaction; approval retries under heavy
  churn; a recompute bug blocks manual entry (it recomputes inside its write transaction).
- Task 13: a second requester may not see "approval in progress" wording (the API returns only a
  job id).

## Extra items named for this phase

- **Biometric sample mapping (questionnaire 3.7).** Brand/model and a one-week anonymized export
  from HR, to build a mapping profile or a parser; whether the device uses HR's employee numbers.
- **`employee_device_ids`.** If the device does not use HR's employee numbers, a mapping from
  device ids to employees is needed.
- **Format C.** A third DTR file format, once a real export shows one is needed.
- **Notifications for corrections.** The employee and the reviewer are not notified when a
  correction is filed, approved or rejected.
- **Payroll-group-aware period exclusion (Phase 6).** Period approval and its lock are company
  wide today.
- **Leave and OT inputs (Phase 5).** Approved leave and approved overtime feed the daily
  records; today OT is the engine's unapproved/approved split and leave is not an input.

## Open with HR (non-blocking, from the Phase 4 brief)

No task is blocked. These answers only change data or add a follow-up:

- 3.1-3.6: workweek, shifts, grace, rounding, missing time-out, breaks: a new attendance policy
  version and schedules.
- 3.7: see the biometric sample mapping item above.
- 3.8: official business / field work recording: likely a resolution kind or a Phase 5 request
  type.
- 3.9: correction approver (HR only for now).
- 4.x: OT approval and premiums: Phase 5 / a holiday pay rule version.
- 5.1-5.4: holidays, local holidays per branch, monthly-paid special-day treatment, DOLE
  prior-day rule.
