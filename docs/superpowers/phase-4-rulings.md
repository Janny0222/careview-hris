# Phase 4 — rulings made during execution

Every `Ruling:` line from the SDD ledger, in order (format: what was decided — why — what it costs if wrong). Copied here before the gitignored workspace was deleted.

1. preflight F33: `packages/shared/src/attendance.ts` holds attendance enums only (flags, statuses, resolution kinds, holiday types, shift types, log sources). All DTR import constants (formats, issue codes, fields) live in `packages/shared/src/dtr-impo
2. preflight F38: keep the plan's `sensitive` flags (stricter than doc 03; metadata only). — cost: none (accepted preflight suggestion)
3. preflight F23 (prep): none here. — cost: none (accepted preflight suggestion)
4. preflight F1: `ShiftInstance` carries no window. `attributeLogs(logs, shifts, policy)` computes each window as [start − tolerance, end + tolerance] (rest days: calendar day ± tolerance). Remove windowStart/windowEnd from the type. — cost: none (
5. preflight F25: `cleanLogs(logs, voidedLogIds, policy)`; reasons `DUPLICATE_SCAN` | `VOIDED`. `OUTSIDE_WINDOW` is produced by `attributeLogs` (its `stray` output). — cost: none (accepted preflight suggestion)
6. preflight F35: Review Focus 2 maps to golden G12/G13. — cost: none (accepted preflight suggestion)
7. preflight F7: `processDay` input gains `strayLogs: AttendanceLog[]`; G18 as patched. — cost: none (accepted preflight suggestion)
8. preflight F8: `DayResolution` stays `{kind, reason}`; `computed_from.resolutionId` is asserted in Task 10, not here. — cost: none (accepted preflight suggestion)
9. preflight F9/F10/F11/F4: as patched in the plan (exact flag sets, flexible rules, holiday rule, declared break, G21, G22). — cost: none (accepted preflight suggestion)
10. preflight F1: `resolveShift(s)` return `ShiftInstance` without windows. — cost: none (accepted preflight suggestion)
11. preflight F13: Task 4 creates `apps/api/src/modules/attendance/recompute.ts` (exported no-op `enqueueForWindow`) — add it to its Files; Task 6 modifies it. — cost: none (accepted preflight suggestion)
12. preflight F14: Task 4 consumes `periodsService.assertUnlocked` (Task 1) for the 409 rule. — cost: none (accepted preflight suggestion)
13. preflight F34: drop `organizationService.resolveRef`; department/branch come from `employment_history` columns. — cost: none (accepted preflight suggestion)
14. preflight F26: overnight `break_start` earlier than `start_time` means D+1. — cost: none (accepted preflight suggestion)
15. preflight F2: add `attendance_policies` and `holiday_pay_rules` to `KEEP_TABLES` in `apps/api/tests/setup/db.ts` and add a `resetAttendanceConfig()` helper that restores the seeded v1 policy and DRAFT rule and deletes others; tests that write these t
16. preflight F17: exclusion only on activated versions (`WHERE activated_at IS NOT NULL`); activating a version closes the previous open-ended one (`valid_to = new.valid_from − 1`) in the same transaction. Seed v1 `valid_from = '2000-01-01'`, `activat
17. preflight F37: Files also Modify migrations index, registry, app, `apps/api/tests/setup/db.ts`. — cost: none (accepted preflight suggestion)
18. preflight F3: `attendance-process` queue uses pg-boss policy `stately` (one queued + one active per key), so a recompute sent while the same key runs is queued, not dropped. Test: enqueue while a job with that key is active → a second job runs and 
19. preflight F24: "active for processing" = employment status in (`ACTIVE`, `ON_LEAVE`, `SUSPENDED`) on that date; other statuses get no record. — cost: none (accepted preflight suggestion)
20. preflight F23: extend `clearEmployees()` (tests/setup/employees.ts) to delete attendance rows (records, logs, voids, resolutions, declared breaks, adjustments, overrides, assignments targeting employees) first; later tasks extend it for their tables.
21. preflight F27: a MANUAL/CORRECTION insert hitting the idempotency key → `409 LOG_EXISTS`. — cost: none (accepted preflight suggestion)
22. preflight F29: `POST /attendance/process` on a range that is entirely locked → `409 PERIOD_LOCKED`; partly locked → locked dates skipped and reported in the response. — cost: none (accepted preflight suggestion)
23. preflight F18: `MIN_MATCHES` becomes a parameter of `detectHeader` (employee import keeps 3; DTR uses 2). — cost: none (accepted preflight suggestion)
24. preflight F30: fixture contract consumers are Tasks 8, 9 and 15. — cost: none (accepted preflight suggestion)
25. preflight F31: the contract lists schedule assignments for 0901–0905 (0905 on the overnight schedule) and one separated employee (status RESIGNED before the range end) to exercise `EMPLOYEE_SEPARATED`; Task 15's demo seed assigns the same schedules
26. preflight F32: generator at `apps/api/tests/fixtures/generate-dtr-fixtures.ts`. — cost: none (accepted preflight suggestion)
27. preflight F33: field definitions in `packages/shared/src/dtr-imports.ts`. — cost: none (accepted preflight suggestion)
28. preflight F6: batch statuses copy the real employee-import lifecycle (`IMPORT_BATCH_STATUSES` in packages/shared/src/imports.ts, incl. `UPLOADED`, `PROCESSING`); row statuses copy `IMPORT_ROW_STATUSES` (incl. `SKIPPED`). Use the same names; frozen li
29. preflight F19: `imports.repository.ts` (employee imports) — add a `kind` filter to mapping-profile list/find/update/delete so DTR profiles never appear in the employee wizard; add to Files. — cost: none (accepted preflight suggestion)
30. preflight F12: Format B re-export: when stored `SUMMARY` logs exist for (employee, date) with different times, the row gets WARNING `SUMMARY_CHANGED`; at commit the old SUMMARY pair is voided (void rows with reason "superseded by batch <id>", audited
31. preflight F39: register `/attendance-imports/template` and `/attendance-imports/mapping-profiles` before `/:id`. — cost: none (accepted preflight suggestion)
32. preflight F15: after commit, enqueue processing for all active employees (F24) over the batch range, not only matched ones. — cost: none (accepted preflight suggestion)
33. preflight F20: unknown-employee rows are stored as logs (employee_id NULL) only when their sole INVALID issue is `UNKNOWN_EMPLOYEE`. — cost: none (accepted preflight suggestion)
34. preflight F36: relink is Task 9 (Global Constraints' "Task 8" is a typo). — cost: none (accepted preflight suggestion)
35. preflight F16: period approval runs on its own queue `attendance-period-approve` (stately, key = periodId). — cost: none (accepted preflight suggestion)
36. preflight F21: the lock test covers manual log, resolution, void, import row, schedule override and recompute; correction approval gets its own lock test in Task 11. — cost: none (accepted preflight suggestion)
37. preflight F22: `ACCEPT_AS_IS` clears every discrepancy kind on that day, including `OT_UNAPPROVED` (payroll still pays approved OT only); `ACCEPT_UNAPPROVED_OT` remains for clearing only OT; `EXCUSED` = status OK, flag `EXCUSED`, minutes as computed.
38. preflight F8: assert `computed_from.resolutionId` here. — cost: none (accepted preflight suggestion)
39. preflight F28: add `'attendance-proofs'` to `StoragePrefix`. — cost: none (accepted preflight suggestion)
40. preflight F40: `/me/attendance/corrections/:id` routes always query with `employee_id = session employee`; update the self-routes comment accordingly. — cost: none (accepted preflight suggestion)
41. preflight F21: own lock test for correction approval. — cost: none (accepted preflight suggestion)
42. preflight F5: journeys run import → correction → re-import → approve-and-locked last. e2e global setup resets the demo attendance state (deletes demo period approvals, batches, logs, records for the demo range via a dev/test-only reset in the s
43. preflight F31: demo seed assigns the contract's schedules to 0901–0905. — cost: none (accepted preflight suggestion)
44. plan golden table patched (F4,F7,F9,F10,F11,F26): exact flag sets, G18 minutes, G21 declared break, G22 flexible — cost: none
45. mixed typed/untyped logs -> INCOMPLETE (plan groups mixed with odd/missing) — cost: none.
46. rest-day log within tolerance after a night shift's end (e.g. 09:00 after 07:00 end) attributes to the night shift — tolerance-based attribution per doc 05 §6; such logs make the night shift odd/odd-pair -> PENDING_REVIEW, never silent — cost: a real early rest-day punch needs a human resolution. Final review to re-check.
47. policy gains otTailMinutes (default 480); workday window = [start − tolerance, end + otTail]; workday windows beat rest-day windows; G17 must pass end-to-end — real OT past 21:00 must not be stray — cost: a rest-day punch within 8h after a workday shift ends attributes to that shift (surfaces as PENDING_REVIEW). Carry -> Task 5: attendance_policies.ot_tail_minutes column, seed 480.
48. shift=null with logs -> flags NO_SCHEDULE (+PRESENT), PENDING_REVIEW, minutes per rest-day rule; NO_SCHEDULE added to shared ATTENDANCE_FLAGS — Decision 11 — cost: none.
49. Task 3 judgement calls accepted (resolutions keep minutes; break deduction only when span covers window; flex overbreak not double-counted; usedLogIds = cleaned logs) — cost: none.
50. flexible undertime = max(0, expected − worked), early leave adds nothing — cost: none.
51. late/undertime exclude overlap with the assumed unpaid break window (an unworked lunch is never late/undertime) — amends plan metric rule — cost: none.
52. OT tail beyond end+tolerance captures only OUT/untyped logs; a typed IN there belongs to the next window — cost: untyped devices still attribute early rest-day punches to the prior shift (PENDING_REVIEW).
53. declared break replaces logged gaps entirely; rounding block ≤0 treated as EXACT — cost: none.
54. a typed IN after a workday shift's end loses to any other (rest-day or workday) window claiming it; with no other claimant it stays with the shift — confirms implementer's reading of OT-tail rule — cost: none.
55. with a declared break, worked = sum(pairs) + gapsInsideShift − max(declared, scheduledUnpaid), and the ND break window length = max(declared, scheduledUnpaid) — declared replaces gaps entirely — cost: none.
56. declared break deduction = unpaid ? max(declared, scheduled) : max(0, declared − scheduled); with a declared break ND uses the same merged intervals as worked minus a window of the deducted length — cost: none.
57. schedules must list every day key exactly once with explicit isRestDay; resolver throws on a missing key — silent rest days hide missing workdays — cost: none (reverses implementer judgement call).
58. Task 6 wires Phase 3 employment-history changes (department/branch moves, status changes) to recompute.enqueueForWindow for that employee from the change date — cost: none. Carry -> Task 6.
59. holiday pay rule activation requires actor ∉ {created_by} ∪ editor_ids, plus { sourceReference ≥10 chars, ≠ stored, not containing "NOT VALIDATED", verifiedAgainstSource: true } — doc 03 §3 maker-checker for statutory tables — cost: none.
60. Task 5 fix adds migration 0021-pay-rule-editors, so later plan migrations shift +1 (Task 6 attendance -> 0022, Task 8 dtr-imports -> 0023, Task 11 corrections -> 0024) — keeps static list linear — cost: none. Carry into Task 6/8/11 dispatches.
61. schedules.test.ts 20x31 batched-vs-per-day test times out at the 5s default (620 sequential resolveShift calls ≈2.5k queries; fails identically without Task 5 changes) — controller gave it an explicit 60s timeout, test-only — cost: none.
62. recompute expands scopes to employees with existing unapproved/unlocked records in the window (implementer's deviation accepted) — avoids creating NO_LOGS records for never-processed ranges and lets RESIGNED status changes delete stale records; F24 status check stays in the job — cost: backdated reactivation with no records needs manual Process range.
63. all per-employee attendance processing goes through one exported function: one tx, pg_advisory_xact_lock per employee in sorted order, read-compute-write; chunked jobs ≤50 emp × 62 days; Tasks 10/11 must reuse it — cost: none.
64. input hash includes an exported engine version constant — lets Process range re-apply engine fixes — cost: none.
65. superseded SUMMARY logs are un-voided when re-imported (payload.restores; Task 9 commit deletes those void rows + adjustment + audit dtr.log_restored); human voids never restored — cost: none.
66. EMPLOYEE_SEPARATED next-day tolerance only when the previous day's resolved shift is a crossing workday — doc 08 §5 — cost: none.
67. commit links NULL-employee logs for matched employee numbers (permitted relink UPDATE, lock first, audit dtr.relinked) — cost: none.
68. DTR batch stats fields stay row counts; log-level counts added as logsInserted/logsAlreadyStored/logsLinked/logsSuperseded/logsRestored — cost: none.
69. period lock protocol — writers (manual log, resolution, void, DTR commit chunk, relink, schedule override/assignment, processRange chunk) take employee advisory locks then payroll_periods FOR SHARE inside their write tx; approval job = processRange then one tx with period FOR UPDATE + re-check + APPROVED; approval takes no employee locks (no cycle) — closes Task 1/6/9 carries — cost: brief writer stalls during approval tx.
70. accept approval step-2 stale check (pendingChanges under FOR UPDATE, back to step 1 up to 3x, then RECORDS_CHANGING retry) — without it approval can lock records stale from async writers — cost: approval retries under heavy churn.
71. approval logic lives in attendance/period-approval.service.ts injected into periodsRoutes (avoids import cycle) — cost: none.
72. manual entry recomputes inside its write tx (failure rolls back entry) — consistent with lock-first protocol — cost: a recompute bug blocks manual entry.
73. policy gaps are possible (validTo without successor) — block approval with PROCESSING_ERRORS — cost: none. Fix round 1 sent (resume implementer).
74. Task 11 error codes accepted — self-decision 409 SAME_AUTHOR (existing maker-checker code), decided/double approve 409 INVALID_STATE, one-pending 409 CORRECTION_EXISTS, future/non-workday 400 VALIDATION_FAILED; version + requested_by columns and corrections.repository.ts accepted — consistency with existing codes — cost: none.
75. I1 fix — approval skips requested times already present as a live log (recorded in audit/adjustment); time matching a voided log → 409 LOG_EXISTS (human voids never restored); duplicate times within a request → 400 at filing — cost: none. Fix round 1 sent.
76. Task 12 owns stabilising the web test flake (root cause in web vitest/testing-library setup: asyncUtilTimeout/testTimeout/parallelism, no retries) because its brief requires full suite 3× green — closes the carried web-flake item — cost: slightly slower web tests.
77. keep existing "Administration" nav group for policies/pay rules instead of doc 09 "Settings" (avoids churn; rename is cosmetic) — cost: label differs from doc 09 until final review.
78. duplicate file follows the API (upload returns duplicateFile flag; confirm 409 DUPLICATE_FILE with overrideReason) — controller dispatch text was wrong — cost: none.
79. "approval already in progress" best effort (API returns only a job id) — cost: second requester may not see in-progress wording.
80. Review step shows row counts only; log-level counts shown on Results ("Rows in the file" / "Logs written") — log counts exist only after commit — cost: none.
81. reject sends {note, version} (API requires version) — cost: none.
82. add GET /me/attendance/current-period (self:attendance; {id,startDate,endDate,status}|null for the period covering today Manila); tile shows "No cutoff set" when null — never hardcode pay frequency — cost: one small self route. Fix round 1 sent (no e2e/full suite this round: controller dev servers on 4000/5173 for user UI preview).
83. e2e resets dev DB demo range + re-seeds demo users (existing e2e design, synthetic data); locked-period e2e asserts dialog API text + records "Locked period" badge; approve journey resolves ~130 no-punch days via API (one via dialog) — cost: none.
84. narrow reset to demo employees (D0001–D0012, 0901–0906), demo batches by reliable marker, NULL-employee logs only of demo batches, DEMO period only; test proving non-demo data survives — cost: none. Fix round 1 sent.
85. I4 — OT candidate = sum of paired worked time after shift end (not last OUT − shift end), deviating from the plan's literal metric rule — a reasonable payroll user expects only worked time — cost: plan text differs; documented in follow-ups.
86. I3 overrides the earlier night-shift/rest-day attribution ruling's cost claim — add flag AMBIGUOUS_ATTRIBUTION (→ PENDING_REVIEW) for untyped logs that could belong to a rest day after a night shift; migration 0025 extends the flags CHECK — cost: more review-queue items for untyped devices.
87. bump ATTENDANCE_ENGINE_VERSION to 2 (I1/I3/I4 change engine output; folded into input hash so unlocked records recompute) — cost: one-time recompute churn.
88. I5 — accept archived/separated employees' logs dated on or before the separation effective date (plus the bounded next-day tolerance), reject after — doc 08 §5 — cost: none.
89. fix wave also takes M2 (resolution contradicted by later logs keeps PENDING_REVIEW), M3 (runbook wording on seeded DRAFT), M6 (filter lock-wait helpers + relink-under-lock test), M9 (docs drift); M1, M4, M5, M7, M8, M10 stay follow-ups — cost: slightly larger fix wave.
90. the 3 re-review residuals stay follow-ups, recorded in docs/superpowers/phase-4-followups.md — I3 errs toward review not silent pay; I3-tolerance and M2-relink are narrow paths HR can still catch at period review; no second fix wave per process — cost: a rest-day stint just after a night shift or a relinked contradicting log can pass unreviewed until fixed.
