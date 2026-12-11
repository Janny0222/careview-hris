# Phase 4 — Attendance Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** HR and the Payroll Officer can define work schedules (fixed, overnight, flexible, rotating) and assign them to employees, departments or branches; maintain the holiday calendar; version the attendance policy and the holiday pay rules; enter DTR by hand or import it from Excel (Format A raw biometric logs, Format B daily summary); and let a pure attendance engine turn logs into daily records. Ambiguous days go to a discrepancy queue, employees file corrections, and the Payroll Officer approves a period's attendance, which locks it.

**Architecture:** Five new API modules follow the Phase 2/3 pattern (routes → controller → service → repository): `payroll-periods`, `schedules`, `holidays` (holidays, holiday pay rules, attendance policies), `attendance` (records, manual entry, discrepancies, corrections, processing) and `attendance-imports`. The engine is pure TypeScript in `packages/payroll-engine/src/attendance/` (doc 05 §6): no DB, no clock, fully unit-tested against golden cases. `attendance-process` jobs build the engine input from the DB and upsert `daily_attendance_records`. The spreadsheet parse library from Phase 3 is moved to `apps/api/src/lib/spreadsheet/` and generalized so both importers share it. The web app gains an Attendance area (back office) and "My attendance" in the employee portal.

**Tech Stack:** Phase 3 stack. No new runtime dependency is expected. Engine time math uses integer minutes on Asia/Manila local time (UTC+8, no DST) through one helper module, not `Date` arithmetic in local time zones.

**Spec:** `docs/phase-1/13-development-roadmap.md` (Phase 4 row: tasks, acceptance and tests are binding), together with `01-product-requirements.md` (§ modules 5–8), `02-business-workflows.md` (B3, B4), `03-roles-permissions.md` (§2 Schedules & holidays, Attendance; §3; §4.6), `05-system-architecture.md` (§3 modules, §6 attendance engine, §7 jobs, §9 API), `06-database-design.md` (Schedules, holidays, attendance; §3.2), `07-payroll-calculation-strategy.md` (§4, §5 — minutes only this phase), `08-excel-import-strategy.md` (§2.2, §2.3, §3–§8, §10, §11), `09-ui-ux-design.md` (§2.2 attendance badges, §4.1, §5.4, §5.6), `10-security-privacy.md` (audited actions), `12-company-policy-questionnaire.md` (§3, §5), and `docs/superpowers/phase-3-followups.md`.

## Controller decisions

The spec documents leave these open or conflict with each other. Each decision is final for Phase 4.

1. **No biometric sample yet** (questionnaire 3.7). Formats A and B are built on Careview's own templates (doc 08 §2.2/§2.3) plus header-alias detection and saved mapping profiles (doc 08 §3). Device-specific quirks are handled when the sample arrives, as a mapping profile or a small parser follow-up. `employee_device_ids` (doc 08 §5, "confirm") is deferred: matching is by exact employee number only.
2. **Payroll periods start here, minimally.** Phase 4 needs "mark period attendance approved" (doc 03) and "locked-period rows rejected" (acceptance). Migration adds `payroll_periods` (code, frequency, start_date, end_date, pay_date null, attendance_status `OPEN`/`APPROVED`) with an exclusion constraint so periods never overlap. Phase 6 adds payroll groups (and widens the exclusion to per group), runs and the payroll lock. **Lock rule this phase:** a date inside a period whose `attendance_status = 'APPROVED'` is locked. Imports, manual entries, resolutions, corrections and recomputes on a locked date are rejected with `409 PERIOD_LOCKED` (import rows: issue `PERIOD_LOCKED`, row `INVALID`). Reopening (`APPROVED → OPEN`) needs `attendance:period:approve` plus a reason, and is audited.
3. **A missing log is never an absence** (doc 02 B4 rule). A scheduled workday with no logs gets flag `NO_LOGS` and status `PENDING_REVIEW`. Only a human resolution (`MARK_ABSENT`) produces `ABSENT`.
4. **Raw logs are insert-only; corrections are layered.** Manual entries and approved corrections add rows to `raw_attendance_logs` with `source` `MANUAL` or `CORRECTION` (batch_id null, `entered_by`, `reason`). A wrong imported log is never edited or deleted: it is voided by an `attendance_log_voids` row (log_id unique, reason, voided_by). Day-level decisions (`ACCEPT_AS_IS`, `MARK_ABSENT`, `EXCUSED`, `ACCEPT_UNAPPROVED_OT`) are rows in `attendance_day_resolutions` (employee_id, work_date unique, kind, reason). Every one of these writes an `attendance_adjustments` row (field, old, new, reason, source `MANUAL`/`CORRECTION_REQUEST`) and an audit entry, then recomputes the day. The engine input is always: live logs − voids + resolution, so a recompute is deterministic.
5. **Who approves corrections:** HR only (doc 03 matrix; questionnaire 3.9 unanswered). An approver can never approve their own request (enforced; the requester is an employee anyway).
6. **Attendance policy versions** are company policy, not statute. Migration seeds version 1 as **active** with neutral defaults so the engine can run: grace 0 min, late mode `FROM_START`, exact late/undertime rounding, duplicate-scan window 60 s, minimum OT block 30 min, attribution tolerance 240 min, ND window 22:00–06:00, normal day 480 min, label "Default — pending HR confirmation (questionnaire §3)". HR changes values by creating a new version with `valid_from`; versions never overlap (exclusion). Activation needs `attendance_policy:manage` (sensitive, audited). No second approver (doc 03 §3 lists none).
7. **Holiday pay rules are statutory multipliers** (doc 07 §5) and are not used for any computation in Phase 4 (the engine produces minutes only). They are stored as versions with maker-checker: `activated_by ≠ created_by` (same rule as statutory tables, doc 03 §3). Migration seeds **one DRAFT** version built from doc 07 §5 with `source_reference` "Labor Code Arts. 87, 93, 94, 86; DOLE holiday advisories — NOT VALIDATED" and `created_by` NULL. Nothing is ever seeded as active. Multipliers are stored as decimal strings.
8. **Holidays:** no national holidays are seeded (each year's proclamation must be entered with its `source_reference`). Unique `(date, branch_id NULLS NOT DISTINCT, name)`, so a double regular holiday is two rows. Types: `REGULAR`, `SPECIAL_NON_WORKING`, `SPECIAL_WORKING`, `LOCAL` (branch_id required), `COMPANY`. Daily records store `holiday_ids uuid[]` (doc 06 says one `holiday_id`; an array keeps double holidays). Demo seed adds synthetic holidays named "DEMO …".
9. **Schedules:** `shift_type` is `FIXED`, `FLEXIBLE` or `ROTATING`. Night/overnight is derived from `crosses_midnight` (doc 06's `NIGHT`/`CUSTOM` are dropped). Schedule days add `break_start` (nullable; if null the engine assumes the unpaid break is centred on the shift midpoint) so unlogged breaks can be placed for ND. Rotating schedules have `rotation_length_days`; assignments carry `rotation_anchor_date` (day 1). Split shifts are not modelled (multiple pairs inside one window are supported). Resolution order is employee > department > branch (doc 06); at one level, assignments never overlap (exclusion on target, daterange). `schedule_overrides` (one per employee+date) handle swaps. An employee's department/branch on a date comes from the Phase 3 assignment history.
10. **Schedule edits** are allowed and audited. Each daily record keeps `shift_snapshot`, so history is self-describing. Any change to a schedule, assignment, override, holiday or policy version enqueues recomputation of **existing unlocked** daily records in the affected date window. Locked records are never touched.
11. **Which days get records:** processing a range covers every employee whose employment status (Phase 3 history) is active on at least one day of the range, for each such day. Days with no resolvable schedule get flag `NO_SCHEDULE` and status `PENDING_REVIEW` (only if they have logs; an unscheduled day without logs gets no record). Processing runs after an import commit (for the batch range), after manual entry/resolution/correction (that day), after the changes in Decision 10, and on demand ("Process range", `attendance:manage`).
12. **Leave and approved OT inputs** belong to Phase 5. The engine signature already accepts them (types defined now, `null`/`0` passed in Phase 4). OT beyond the shift is `ot_candidate_min` with flag `OT_UNAPPROVED`; `ot_approved_min` stays 0. The discrepancy queue lists `OT_UNAPPROVED`; it can be accepted with a reason (`ACCEPT_UNAPPROVED_OT`, which only clears the queue entry; payroll still pays only approved OT).
13. **DTR import staging rows are not encrypted** (no gov IDs: employee number, timestamps, device id). Error reports and staging follow Phase 3 otherwise: validation and commit always run as jobs; error report = original rows + Status, Error Codes, Messages, formula-escaped.
14. **Format B rows become logs.** Each row with Time In/Out becomes an `IN` and an `OUT` log (`device_id` `'SUMMARY'`). `Break Minutes` is kept per (employee, work_date) as a declared break and passed to the engine. Time Out earlier than Time In is next day only if the resolved shift for that date crosses midnight; otherwise the row is `INVALID` `TIME_OUT_BEFORE_IN` (doc 08 §2.3).
15. **Idempotency key** on `raw_attendance_logs` is `UNIQUE NULLS NOT DISTINCT (employee_no_raw, logged_at, log_type, device_id)` (doc 06; NULLS NOT DISTINCT so blank type/device still dedupe). Re-importing the same rows inserts zero logs (`ALREADY_IMPORTED`). The same file (sha256) for an overlapping range is blocked unless the user gives an override reason (doc 08 §6).
16. **Import range window:** a log is in range if its Manila calendar date is within `[range_start, range_end + 1 day]` (the extra day holds OUTs of overnight shifts). Earlier or later → `OUT_OF_RANGE` (INVALID). Records are built only for work dates in `[range_start, range_end]`.
17. **Timestamps** are interpreted as Asia/Manila. Excel date-time cells/serials: always accepted (respect `date1904`). Text: ISO `YYYY-MM-DD HH:mm[:ss]` always; `MM/DD/YYYY HH:mm` or `DD/MM/YYYY HH:mm` only when chosen in the mapping (Phase 3 Decision 12). Times in Format B: `HH:mm`, `H:mm`, `HH:mm:ss`, Excel time fractions; `h:mm AM/PM` accepted.
18. **Permissions** (doc 03 `resource:action[:scope]`), listed in Task 1.

## Global Constraints

- Never use real employee data anywhere: seeds, fixtures, tests, e2e, screenshots or docs. All names, numbers and IDs are synthetic, generated from fixed lists by a seeded generator. The biometric sample, when it arrives, must be anonymized before it enters the repo.
- Do not hardcode unverified statutory rates. Holiday multipliers exist only as a DRAFT data row marked NOT VALIDATED (Decision 7); no code path reads a multiplier this phase. The ND window is a policy data value, not a code constant.
- Never expose credentials. No secrets in the repo, logs, audit rows or API responses.
- Maker-checker: holiday pay rule activation requires `activated_by ≠ created_by`. Payroll-run maker-checker arrives in Phase 6.
- Audit every create, update, archive, delete, activation, resolution, void, correction decision, import step, period approval and reopen in the same transaction as the change, through `auditService.record(entry, { transaction })`. Doc 10 lists "attendance corrections & manual edits" as audited actions.
- Raw attendance logs are insert-only: no UPDATE or DELETE path exists in code, and a DB trigger rejects UPDATE/DELETE on `raw_attendance_logs` (except `employee_id` re-link from NULL, see Task 8).
- All dates and times are Asia/Manila. Work dates are `date` (`YYYY-MM-DD` strings in JSON). Instants are `timestamptz`. The engine works on local minutes; no code formats a Manila date with `toISOString().slice(0,10)`.
- Postgres dev runs on host port **5434**. Migrations continue at **0017**, appended to the static list in `apps/api/src/db/migrations/index.ts`; CHECK lists are literal arrays frozen in the migration (Phase 3 final review B7), not read from live constants. Seeding migrations are idempotent (`ON CONFLICT DO NOTHING`).
- Expected DB errors never surface as 500: `23P01` (exclusion), `23505`, `23503`, `40P01`, `40001` are already mapped; new constraints must map to a domain code (`SCHEDULE_OVERLAP`, `PERIOD_OVERLAP`, `POLICY_OVERLAP`, …) in the service.
- Every route goes through `routeRegistry` (permission matrix + OpenAPI tests). Any task that adds or changes routes regenerates and commits `docs/api/openapi.json`.
- Employee self-service endpoints live under `/api/v1/me/*` and derive the employee from the session only (doc 03 §4.6).
- Every commit ends with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (subagents may use their own harness attribution).
- After every task the app still works and `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` pass. Docker Desktop must be running.

## Review Focus

1. **Overnight shift across a date or period boundary.** A 22:00–07:00 shift on the last day of a cutoff has its OUT at 07:02 the next morning, which may fall in the next period or the next import file. Expected: the OUT attributes to the previous work date's shift (not to the calendar date), the next-day log is accepted by the range window (Decision 16), and Format B `22:00 / 07:00` on an overnight shift is valid while the same times on a day shift are `TIME_OUT_BEFORE_IN`. Tests: Task 2 `overnight log attributes to previous work date`, Task 8 `format B time out before in only valid on overnight shift`.
2. **Device without log types.** Every log has a blank type. Expected: pairs are inferred by alternation with flag `INFERRED_TYPES`; an odd number of logs in a window gives `PENDING_REVIEW`, never a guessed OUT. Test: Task 2 golden G11/G12.
3. **Re-importing.** The same file again, or an overlapping export with a few extra days. Expected: the same file for an overlapping range is blocked without an override reason; with a reason, or with a different file covering the same days, already-stored logs are skipped as `ALREADY_IMPORTED` and only new logs are inserted; daily records are not duplicated. Test: Task 9 `re-import creates zero new rows`.
4. **Timezone of Excel date-times.** A cell holding `2026-12-01 07:58` (serial) must be stored as `2026-12-01T07:58:00+08:00`, not shifted 8 hours; text `01/02/2026 08:00` without a chosen MDY/DMY format is `AMBIGUOUS_DATE`. Test: Task 7 `excel datetime serial is Manila local` and `text datetime needs explicit format`.
5. **Changes after approval.** A schedule, holiday or policy change, or an import, touches dates in an APPROVED period. Expected: no locked record changes, manual edits/corrections/resolutions return `409 PERIOD_LOCKED`, import rows on those dates are `INVALID PERIOD_LOCKED`, and records outside the locked period still recompute. Test: Task 10 `approved period is locked against every write path`.

## Prerequisites (human)

- Start Docker Desktop. Run `pnpm db:up` (Postgres + ClamAV, as in Phase 3).
- Not blocking: questionnaire §3 answers (grace, rounding, breaks, shifts) and §5 (holidays) only change policy data; the biometric sample (3.7) becomes a mapping profile or a follow-up task.

## Golden attendance cases

Binding expected values for the engine (Task 2/3 tests use these exactly). Unless stated: work date D = 2026-12-01 (a Tuesday, ordinary day), schedule `FIXED` 08:00–17:00, unpaid break 60 min with `break_start` 12:00, expected 480 min, `ot_eligible` and `nd_eligible` true. Policy = seeded v1 (grace 0, `FROM_START`, exact rounding, duplicate window 60 s, min OT 30, tolerance 240, ND 22:00–06:00, normal day 480). Times are Manila local; `+1` means D+1.

Metric rules (the engine must implement exactly these):
- **Pairs** are formed from the attributed, cleaned logs in time order. Typed logs pair `IN`→next `OUT`. If every log is untyped, types alternate starting with `IN` (flag `INFERRED_TYPES`). Mixed typed/untyped, an odd count, `OUT` before any `IN`, or two `IN`s in a row → status `PENDING_REVIEW` (flags `INCOMPLETE` for odd/missing, `SEQUENCE_ERROR` for order problems) and all minute metrics 0.
- **Gaps** = time between consecutive pairs that lies inside [shift start, shift end]. `break_min` = sum of gaps.
- **Unpaid break deduction:** if the break is unpaid and the paired coverage spans the assumed break window (break_start .. +break; or centred on the midpoint), deduct `max(0, scheduledBreak − break_min)` from worked time (logged gaps are already excluded from pair time).
- `worked_min` = sum of pair durations − unpaid break deduction.
- `late_min` = first IN − shift start if > grace (`FROM_START`: whole difference counts once grace is exceeded; `BEYOND_GRACE`: difference − grace), then rounded per policy.
- `undertime_min` = (shift end − last OUT, if positive) + overbreak (`max(0, break_min − scheduledBreak)`, flag `OVERBREAK`), then rounded.
- `regular_min` = `max(0, expected − late − undertime)` on a scheduled workday with a complete record.
- `ot_candidate_min` = last OUT − shift end, if ≥ min OT block (else 0) and the schedule is OT-eligible; flag `OT_UNAPPROVED` when > 0 and approved OT is 0.
- **ND** = overlap of worked intervals (pairs minus the assumed unpaid break window when the break is unlogged) with the ND window; split into `nd_min` (before shift end) and `nd_ot_min` (after shift end).
- **Rest day or unscheduled worked day:** no late/undertime; `regular_min` = min(worked, normal day), `ot_candidate_min` = the rest (≥ min OT block), no break deduction.
- **Flexible:** late measured from `flex_core_start`; undertime = expected − worked when worked < expected (plus any early leave before `flex_core_end`). The day's `start_time`/`end_time` are the outer band (used only for the attribution window); the assumed unpaid break is centred on the midpoint of the flex core; "shift end" for the OT/ND split = first IN + expected + unpaid break; `regular_min` = expected − late − undertime.
- **Declared break (Format B):** when `declaredBreakMinutes` is present it replaces gap-derived `break_min`; worked = pair time − max(declared, scheduled unpaid break); overbreak = max(0, declared − scheduled).
- **Holidays:** a `REGULAR`, `SPECIAL_NON_WORKING`, `LOCAL` or `COMPANY` holiday on a scheduled workday with no logs → flag `HOLIDAY`, status OK, no `NO_LOGS`. `SPECIAL_WORKING` behaves as an ordinary day (flag `HOLIDAY` still set when listed, but `NO_LOGS` applies).
- **Stray logs** (outside every window) are passed to `processDay` as `strayLogs`; any stray log → flag `STRAY_LOG`, status `PENDING_REVIEW`, minutes still computed from the complete pairs.
- **Flags are an exact set.** `OK`/`PENDING_REVIEW` are statuses, not flags. `PRESENT` is set on every day with at least one complete pair and no pairing problem. When pairing fails, `INFERRED_TYPES` is not set. A resolution keeps the computed flags and adds its own (`ABSENT`, `EXCUSED`, `ACCEPTED`, `OT_ACCEPTED`) and sets status OK.
- **Overnight `break_start`:** on a crossing shift, a `break_start` earlier than `start_time` is on D+1.

| # | Case | Logs | Expected |
|---|---|---|---|
| G1 | Normal day | IN 07:58, OUT 17:05 | worked 487, regular 480, late 0, undertime 0, ot 0, nd 0, flags {`PRESENT`}, OK |
| G2 | Duplicate scans | IN 07:58:00, IN 07:58:40, OUT 17:00:00, OUT 17:00:30 | 2 logs ignored `DUPLICATE_SCAN` (keep first of each burst); worked 482, regular 480, flags {`PRESENT`}, OK |
| G3 | Late + undertime | IN 08:15, OUT 16:30 | late 15, undertime 30, worked 435, regular 435, flags {`PRESENT`,`LATE`,`UNDERTIME`}, OK |
| G4 | Missing OUT | IN 07:55 | flags {`INCOMPLETE`}, `PENDING_REVIEW`; all minutes 0 |
| G5 | Multiple breaks | IN 08:00, OUT 12:00, IN 12:45, OUT 15:00, IN 15:15, OUT 17:00 | break 60, worked 480, regular 480, flags {`PRESENT`}, OK |
| G6 | Overbreak | IN 08:00, OUT 12:00, IN 13:30, OUT 17:00 | break 90, undertime 30, worked 450, regular 450, flags {`PRESENT`,`OVERBREAK`,`UNDERTIME`}, OK |
| G7 | Overnight shift (22:00–07:00 +1, break_start 02:00) | IN 21:55, OUT 07:02 (+1) | attributed to D; worked 487, regular 480, nd 420 (480 window − 60 break), nd_ot 0, flags {`PRESENT`}, OK |
| G8 | Rest day worked (D is a rest day) | IN 09:00, OUT 15:00 | worked 360, regular 360, ot 0, flags {`PRESENT`,`REST_DAY`,`REST_DAY_WORKED`}, OK |
| G9 | Rest day, no logs | — | flags {`REST_DAY`}, OK, all 0 |
| G10 | Regular holiday, not worked | — | flags {`HOLIDAY`}, holiday_ids [h], OK, all 0 |
| G11 | Regular holiday, worked | IN 08:00, OUT 17:00 | worked 480, regular 480, flags {`PRESENT`,`HOLIDAY`}, OK |
| G12 | Untyped logs | 07:59, 17:02 (no type) | inferred IN/OUT, worked 483, regular 480, flags {`PRESENT`,`INFERRED_TYPES`}, OK |
| G13 | Untyped odd count | 07:59, 12:01, 17:02 | flags {`INCOMPLETE`}, `PENDING_REVIEW`, minutes 0 |
| G14 | No logs, workday | — | flags {`NO_LOGS`}, `PENDING_REVIEW` (never `ABSENT`) |
| G15 | OUT before IN | OUT 07:58, IN 17:03 | flags {`SEQUENCE_ERROR`}, `PENDING_REVIEW`, minutes 0 |
| G16 | Unapproved OT | IN 08:00, OUT 19:00 | worked 600, regular 480, ot_candidate 120, flags {`PRESENT`,`OT_UNAPPROVED`}, OK |
| G17 | OT into ND | IN 08:00, OUT 23:00 | worked 840, regular 480, ot_candidate 360, nd 0, nd_ot 60, flags {`PRESENT`,`OT_UNAPPROVED`}, OK |
| G18 | Stray log | IN 08:00, OUT 17:00 plus a log at 02:00 (D) | the 02:00 log is outside every window (tolerance 240 from 08:00 = 04:00): it is a stray log (`OUTSIDE_WINDOW` from `attributeLogs`, passed as `strayLogs`); worked 480, regular 480, flags {`PRESENT`,`STRAY_LOG`}, `PENDING_REVIEW` |
| G19 | Resolution `MARK_ABSENT` on G14 | — | flags {`NO_LOGS`,`ABSENT`}, OK, minutes 0 (the resolution id in `computed_from` is asserted by the Task 10 API test, not the engine) |
| G20 | Resolution `ACCEPT_AS_IS` on G4 | IN 07:55 | flags {`INCOMPLETE`,`ACCEPTED`}, OK, minutes 0 |
| G21 | Format B declared break | IN 08:00, OUT 17:00, declaredBreakMinutes 90 | break 90, worked 450, undertime 30, regular 450, flags {`PRESENT`,`OVERBREAK`,`UNDERTIME`}, OK |
| G22 | Flexible (band 06:00–20:00, core 10:00–15:00, expected 480, break 60 unpaid) | IN 09:30, OUT 18:00 | late 0, worked 450, undertime 30, regular 450, ot 0, flags {`PRESENT`,`UNDERTIME`}, OK |

(Engine status values are `OK` and `PENDING_REVIEW` only. Period approval is the separate `approved` column on records, set by Task 10.)

Import-level golden cases (Task 9 acceptance): unknown employee (row `INVALID UNKNOWN_EMPLOYEE`, raw log stored with `employee_id` NULL), duplicate row in file (`DUPLICATE_IN_FILE`), re-import (`ALREADY_IMPORTED`, zero new rows), locked date (`PERIOD_LOCKED`).

---

### Task 1: Phase 4 permissions, settings and payroll periods

**Files:**
- Modify: `packages/shared/src/permissions.ts`, `packages/shared/src/permissions.test.ts`, `apps/api/src/db/migrations/index.ts`, `apps/api/src/routes/registry.ts`, `apps/api/src/app.ts`, `apps/api/tests/{rbac.test.ts,auth.test.ts}` (expectations)
- Create: `apps/api/src/db/migrations/0017-phase4-permissions.ts`, `apps/api/src/db/migrations/0018-payroll-periods.ts`, `packages/shared/src/attendance.ts`, `packages/validation/src/periods.ts`, `apps/api/src/modules/payroll-periods/{periods.routes.ts,periods.controller.ts,periods.service.ts,periods.repository.ts,periods.models.ts,index.ts}`
- Test: `apps/api/tests/payroll-periods.test.ts`

**Interfaces:**
- Produces:
  - Permission keys (all `sensitive` as noted):
    - `schedule:read` (no), `schedule:manage` (yes)
    - `holiday:read` (no), `holiday:manage` (yes)
    - `attendance_policy:read` (no), `attendance_policy:manage` (yes)
    - `holiday_pay_rule:read` (no), `holiday_pay_rule:manage` (yes), `holiday_pay_rule:activate` (yes)
    - `attendance:read:all` (yes), `attendance:manage` (yes: manual entry, voids, resolutions, process range), `attendance:import` (yes)
    - `attendance:correction:approve` (yes), `attendance:period:approve` (yes)
    - `payroll_period:read` (no), `payroll_period:manage` (yes)
    - `self:attendance` (no: own schedule, attendance, holidays, own corrections)
  - Default roles (doc 03 §2): SUPER_ADMIN all. PAYROLL_OFFICER adds `schedule:read`, `holiday:read`, `attendance_policy:read`, `holiday_pay_rule:read`, `attendance:read:all`, `attendance:manage`, `attendance:import`, `attendance:period:approve`, `payroll_period:read`, `payroll_period:manage`, `self:attendance`. BOOKKEEPER adds `payroll_period:read`, `self:attendance`. EMPLOYEE adds `self:attendance`.
  - Migration 0017 grants these to the built-in roles idempotently (same pattern as 0011).
  - Migration 0018 `payroll_periods`: id, code text UNIQUE (1–40), frequency CHECK IN ('SEMI_MONTHLY','MONTHLY','WEEKLY','BI_WEEKLY'), start_date, end_date (CHECK end ≥ start, length ≤ 31 days), pay_date null, attendance_status CHECK IN ('OPEN','APPROVED') default 'OPEN', approved_by null, approved_at null, version, audit cols; `EXCLUDE USING gist (daterange(start_date, end_date, '[]') WITH &&)`.
  - `packages/shared/src/attendance.ts`: `ATTENDANCE_FLAGS`, `ATTENDANCE_STATUSES = ['OK','PENDING_REVIEW']`, `RESOLUTION_KINDS`, `HOLIDAY_TYPES`, `SHIFT_TYPES`, `LOG_SOURCES = ['IMPORT','MANUAL','CORRECTION']`, `DTR_FORMATS = ['A','B']`, issue codes for DTR import.
  - `periodsService.lockedDates(from: string, to: string, t?): Promise<Set<string>>` and `assertUnlocked(dates: string[], t?)` → throws `AppError(409, 'PERIOD_LOCKED')`. Every later write path uses these.
  - Routes: `GET /payroll-periods` (`payroll_period:read`, filters by date), `POST /payroll-periods`, `PATCH /payroll-periods/:id` (only while OPEN; `payroll_period:manage`). Approve/reopen routes come in Task 10.
- [ ] Tests first: permission matrix additions; overlap → `409 PERIOD_OVERLAP`; edit of an APPROVED period → `409 PERIOD_LOCKED`; `assertUnlocked` unit cases; audit entries `payroll_period.created/updated`.
- [ ] Implement, regenerate OpenAPI, run the full suite, commit.

### Task 2: Attendance engine — time model, attribution, cleaning and pairing

**Files:**
- Create: `packages/payroll-engine/src/attendance/{types.ts,time.ts,attribute.ts,clean.ts,pair.ts,index.ts}`, `packages/payroll-engine/src/attendance/golden.ts` (the case table as data)
- Modify: `packages/payroll-engine/src/index.ts`
- Test: `packages/payroll-engine/src/attendance/{time.test.ts,attribute.test.ts,clean.test.ts,pair.test.ts}`

**Interfaces:**
- Produces (pure; no `Date.now`, no I/O, no imports from apps):
  - `time.ts`: `type LocalDateTime = string` (`YYYY-MM-DDTHH:mm:ss`, Manila); `toMinute(ldt): number` (minutes since 1970-01-01T00:00 Manila), `fromMinute(n): LocalDateTime`, `addDays(date, n)`, `isoWeekday(date)`, `instantToManila(iso: string): LocalDateTime`, `manilaToInstant(ldt): string` (`+08:00`).
  - `types.ts`: `ShiftDay`, `ShiftInstance { workDate; scheduleId|null; scheduleCode|null; source:'ASSIGNMENT'|'OVERRIDE'; day: ShiftDay; windowStart: LocalDateTime; windowEnd: LocalDateTime; otEligible; ndEligible }` (rest days have a day with `isRestDay` and a window of the calendar day ± tolerance), `AttendanceLog { id; at: LocalDateTime; type:'IN'|'OUT'|null; source }`, `AttendancePolicy`, `Rounding`, `HolidayRef { id; type }`, `DayResolution { kind; reason }`, `LeaveInput` and `ApprovedOtInput` (Phase 5 shapes, documented, unused), `AttendanceFlag`, `DailyAttendanceResult`.
  - `attributeLogs(logs: AttendanceLog[], shifts: ShiftInstance[], policy): { byDate: Map<string, AttendanceLog[]>; stray: AttendanceLog[] }` — window = [start − tolerance, end + tolerance]; when windows overlap (back-to-back overnight shifts), a log goes to the shift whose start or end is nearer; ties go to the earlier shift.
  - `cleanLogs(logs, policy): { kept: AttendanceLog[]; ignored: {logId, reason:'DUPLICATE_SCAN'|'VOIDED'|'OUTSIDE_WINDOW'}[] }` — same type (or both untyped) within `duplicate_scan_seconds` of the kept one → ignored.
  - `pairLogs(kept): { pairs: {in: LocalDateTime; out: LocalDateTime; inferred: boolean}[]; problem: null|'INCOMPLETE'|'SEQUENCE_ERROR'; inferred: boolean }` per the golden metric rules.
- [ ] Tests first: G2, G4, G12, G13, G15, G18 at this level, plus attribution of G7 and back-to-back overnight shifts; `instantToManila('2026-12-01T00:30:00Z') === '2026-12-01T08:30:00'`; ESLint rule (already present) keeps the package out of `apps/web`.
- [ ] Implement, run `pnpm --filter @careview/payroll-engine test`, commit.

### Task 3: Attendance engine — metrics, flags and the golden suite

**Files:**
- Create: `packages/payroll-engine/src/attendance/{metrics.ts,process-day.ts,round.ts}`
- Test: `packages/payroll-engine/src/attendance/{process-day.test.ts,round.test.ts,golden.test.ts}`

**Interfaces:**
- Produces: `processDay(input: { workDate; shift: ShiftInstance|null; logs: AttendanceLog[] /* already attributed */; voidedLogIds: string[]; holidays: HolidayRef[]; declaredBreakMinutes: number|null; leave: LeaveInput|null; approvedOt: ApprovedOtInput|null; resolution: DayResolution|null; policy: AttendancePolicy }): DailyAttendanceResult` with `{ firstIn, lastOut, workedMin, regularMin, lateMin, undertimeMin, breakMin, otCandidateMin, otApprovedMin, ndMin, ndOtMin, restDay, holidayIds, flags, status, pairs, ignoredLogs, usedLogIds, policyVersion }`. `declaredBreakMinutes` (Format B) replaces gap-derived `break_min` when present.
  - `applyRounding(minutes, rounding): number`.
  - Day-type helper for Phase 6: `dayType(restDay, holidays): 'ORDINARY'|'REST_DAY'|'SPECIAL_NON_WORKING'|…` (keys match holiday pay rule `rules` keys).
- [ ] Tests first: `golden.test.ts` runs every row of the Golden table G1–G22 with the exact values; rounding BLOCK UP/DOWN; `BEYOND_GRACE` vs `FROM_START`; `processDay` is deterministic (same input twice → deep-equal output; input not mutated).
- [ ] Implement, run, commit.

### Task 4: Schedules, assignments, overrides and shift resolution

**Files:**
- Create: `apps/api/src/db/migrations/0019-schedules.ts`, `packages/validation/src/schedules.ts`, `apps/api/src/modules/schedules/{schedules.routes.ts,schedules.controller.ts,schedules.service.ts,schedules.repository.ts,schedules.models.ts,resolve-shift.ts,index.ts}`
- Modify: migrations index, registry, app
- Test: `apps/api/tests/schedules.test.ts`, `apps/api/src/modules/schedules/resolve-shift.test.ts`

**Interfaces:**
- Consumes: `periodsService` (Task 1) for nothing yet; Phase 3 employee assignment and status history; `organizationService.resolveRef` for department/branch ids.
- Produces:
  - Migration 0019:
    - `work_schedules`: id, code UNIQUE, name, shift_type CHECK IN ('FIXED','FLEXIBLE','ROTATING'), rotation_length_days int null (required iff ROTATING, 1–31), ot_eligible bool, nd_eligible bool, active bool, version, audit cols.
    - `work_schedule_days`: id, schedule_id FK CASCADE, day_key smallint (ISO weekday 1–7 for FIXED/FLEXIBLE; rotation day 1..length for ROTATING), is_rest_day, start_time time null, end_time time null, crosses_midnight bool (CHECK derived: end ≤ start ⇔ crosses), break_minutes 0–240, break_paid bool, break_start time null, expected_minutes 0–960, flex_core_start/end time null; UNIQUE (schedule_id, day_key); CHECK workday ⇒ start/end not null.
    - `schedule_assignments`: id, target_type CHECK IN ('EMPLOYEE','DEPARTMENT','BRANCH'), target_id uuid, schedule_id FK, valid_from, valid_to null, rotation_anchor_date null (required iff ROTATING), audit cols; `EXCLUDE USING gist (target_type WITH =, target_id WITH =, daterange(valid_from, valid_to, '[]') WITH &&)`.
    - `schedule_overrides`: id, employee_id FK, work_date, is_rest_day, start_time/end_time/crosses_midnight/break_minutes/break_paid/break_start/expected_minutes null-unless-workday, reason, audit cols; UNIQUE (employee_id, work_date).
  - `resolveShift(employeeId: string, workDate: string, t?): Promise<ShiftInstance | null>` and the batched `resolveShifts(employeeIds: string[], from: string, to: string, t?): Promise<Map<string /*employeeId|date*/, ShiftInstance>>` (used by processing; must not query per day). `ShiftDay` and `ShiftInstance` are the engine types from `packages/payroll-engine/src/attendance/types.ts` (Task 2).
  - Routes: `GET/POST /schedules`, `GET/PATCH /schedules/:id` (days replaced as a set, `version` checked), `POST /schedules/:id/archive`; `GET/POST /schedule-assignments`, `PATCH/DELETE /schedule-assignments/:id` (delete only if it never covered a locked date; else end-date it); `GET/POST /schedule-overrides`, `DELETE /schedule-overrides/:id`; `GET /employees/:id/schedule?from&to` (resolved calendar); `GET /me/schedule?from&to` (`self:attendance`). Manage routes need `schedule:manage`, reads `schedule:read`.
  - Every write calls `attendanceRecompute.enqueueForWindow(...)` (a no-op stub exported now from `modules/attendance/recompute.ts`, implemented in Task 6). Writes touching a locked date for an affected employee → `409 PERIOD_LOCKED` (overrides and employee assignments; department/branch assignments are allowed but recompute skips locked records).
- [ ] Tests first: resolution order employee > department > branch; rotation day from anchor (incl. dates before anchor → modulo positive); overnight day instance window ends D+1; override beats assignment; overlap → `409 SCHEDULE_OVERLAP`; batched resolver equals per-day resolver over 31 days for 20 employees; `/me/schedule` returns only own.
- [ ] Implement, OpenAPI, suite, commit.

### Task 5: Holidays, holiday pay rule versions and attendance policy versions

**Files:**
- Create: `apps/api/src/db/migrations/0020-holidays-policies.ts`, `packages/validation/src/holidays.ts`, `apps/api/src/modules/holidays/{holidays.routes.ts,holidays.controller.ts,holidays.service.ts,holidays.repository.ts,holidays.models.ts,policies.service.ts,pay-rules.service.ts,index.ts}`
- Test: `apps/api/tests/holidays.test.ts`, `apps/api/tests/attendance-policies.test.ts`, `apps/api/tests/holiday-pay-rules.test.ts`

**Interfaces:**
- Produces:
  - `holidays`: id, date, name, holiday_type CHECK, branch_id null FK (required iff LOCAL), source_reference text (required for REGULAR/SPECIAL_*), audit cols; `UNIQUE NULLS NOT DISTINCT (date, branch_id, name)`.
  - `attendance_policies`: id, version int UNIQUE, label, valid_from, valid_to null, grace_minutes 0–120, late_mode CHECK IN ('FROM_START','BEYOND_GRACE'), late_rounding jsonb, undertime_rounding jsonb (`{mode:'EXACT'}` or `{mode:'BLOCK', minutes:5|10|15|30, direction:'UP'|'DOWN'}`), duplicate_scan_seconds 0–600, min_ot_minutes 0–240, attribution_tolerance_minutes 30–480, nd_start time, nd_end time, normal_day_minutes 60–720, activated_by, activated_at, audit cols; exclusion on `daterange(valid_from, valid_to,'[]')`. Seed v1 per Decision 6.
  - `holiday_pay_rules`: id, version int UNIQUE, status CHECK IN ('DRAFT','ACTIVE','RETIRED'), valid_from, valid_to null, rules jsonb (`{ [dayType]: { worked: string, notWorked: string|null, ot: string, ndPremium: string } }` with day types ORDINARY, REST_DAY, SPECIAL_NON_WORKING, SPECIAL_NON_WORKING_REST_DAY, REGULAR, REGULAR_REST_DAY, DOUBLE_REGULAR, DOUBLE_REGULAR_REST_DAY, SPECIAL_WORKING; values decimal strings), source_reference, created_by null, activated_by null, activated_at; exclusion on ACTIVE rows' daterange (partial: `WHERE status = 'ACTIVE'`). Seed one DRAFT per Decision 7, values copied from doc 07 §5.
  - Services: `holidaysService.forRange(from, to, branchIds?)`; `policiesService.forDate(date)` / `forRange(from,to)` returning the engine `AttendancePolicy` type (Task 2 types file); `payRulesService.activate(id, actor, { sourceReference })` → `409 SAME_AUTHOR` when `actor = created_by`, `409 POLICY_OVERLAP` on overlap.
  - Routes: holidays CRUD (`holiday:read` / `holiday:manage`; `GET /me/holidays?year` with `self:attendance`, filtered to the employee's branch + national); policies list/create/activate (`attendance_policy:read` / `:manage`; a version may be edited only while not yet active); pay rules list/create draft/update draft/activate/retire (`holiday_pay_rule:*`).
  - Holiday and policy writes call `enqueueForWindow` (Decision 10).
- [ ] Tests first: LOCAL needs branch; double regular holiday allowed (two names); activation by creator rejected; seeded rule is DRAFT and never ACTIVE after migrate; seeded policy v1 active; policy overlap 409; `/me/holidays` hides other branches' local holidays.
- [ ] Implement, OpenAPI, suite, commit.

### Task 6: Attendance schema, processing job and records API

**Files:**
- Create: `apps/api/src/db/migrations/0021-attendance.ts`, `packages/validation/src/attendance.ts`, `apps/api/src/modules/attendance/{attendance.routes.ts,attendance.controller.ts,attendance.service.ts,attendance.repository.ts,attendance.models.ts,process.service.ts,recompute.ts,index.ts}`, `apps/api/src/jobs/handlers/attendance-process.ts`
- Modify: `apps/api/src/jobs/{queues.ts,handlers/index.ts}`, migrations index, registry, app
- Test: `apps/api/tests/attendance-process.test.ts`, `apps/api/tests/attendance-records.test.ts`

**Interfaces:**
- Consumes: `resolveShifts` (Task 4), `holidaysService.forRange`, `policiesService.forRange` (Task 5), `periodsService` (Task 1), engine (Tasks 2–3), Phase 3 employee status/assignment history.
- Produces:
  - Migration 0021:
    - `raw_attendance_logs`: id, batch_id uuid null (FK added in 0022), source CHECK IN ('IMPORT','MANUAL','CORRECTION'), employee_id null FK, employee_no_raw text, logged_at timestamptz, log_type CHECK IN ('IN','OUT') null, device_id text null, source_row int null, raw jsonb, entered_by null, reason null, correction_request_id uuid null (FK added in 0023), created_at; `UNIQUE NULLS NOT DISTINCT (employee_no_raw, logged_at, log_type, device_id)`; index (employee_id, logged_at); trigger rejecting DELETE and any UPDATE except `employee_id` NULL → value.
    - `attendance_declared_breaks`: employee_id, work_date, minutes, batch_id; PK (employee_id, work_date) — latest import wins (audited).
    - `attendance_log_voids`: log_id PK FK, reason, voided_by, created_at.
    - `attendance_day_resolutions`: id, employee_id, work_date, kind CHECK, reason, resolved_by, created_at; UNIQUE (employee_id, work_date).
    - `daily_attendance_records` (doc 06 columns): employee_id, work_date, shift_snapshot jsonb, first_in/last_out timestamptz null, worked_min, regular_min, late_min, undertime_min, break_min, ot_candidate_min, ot_approved_min, nd_min, nd_ot_min, rest_day bool, holiday_ids uuid[], flags text[], status CHECK IN ('OK','PENDING_REVIEW'), computed_from jsonb (`{logIds, ignored, policyVersion, resolutionId, inputHash}`), payroll_period_id null FK, approved bool default false, computed_at; UNIQUE (employee_id, work_date); index (work_date), GIN (flags).
    - `attendance_adjustments`: id, employee_id, work_date, field, old_value jsonb, new_value jsonb, reason, source CHECK IN ('MANUAL','CORRECTION_REQUEST'), ref_id uuid null, actor_id, created_at.
  - `QUEUES.attendanceProcess = 'attendance-process'`: `exclusive`, retryLimit 3, retryDelay 15, explicit `expireInSeconds` 1800. Payload `{ employeeIds: string[] /* ≤ 50 */, from, to, reason }`; singletonKey = sha256 of sorted ids + range.
  - `processRange({ employeeIds?, from, to }, t?)`: loads everything in batched queries (logs in [from − 1 day, to + 1 day], voids, resolutions, declared breaks, shifts, holidays, policies, locked dates), runs the engine per employee-day, and upserts records **only for unlocked dates** (`ON CONFLICT (employee_id, work_date) DO UPDATE ... WHERE NOT approved`). Records whose `inputHash` is unchanged are not rewritten. Sets `payroll_period_id` from the covering period. Stray logs on a date produce a record with `STRAY_LOG` if none exists (Decision 11).
  - `recompute.enqueueForWindow({ employeeIds | departmentId | branchId | all, from, to })`: finds existing unlocked records in the window (Decision 10) and enqueues jobs in chunks of 50 employees.
  - Routes:
    - `GET /attendance/records?from&to&employeeId&branchId&departmentId&status&flag&page&pageSize` (`attendance:read:all`).
    - `GET /attendance/records/:employeeId/:workDate` → record + used/ignored logs + adjustments + resolution.
    - `POST /attendance/process` `{from, to, employeeIds?}` → 202 `{ jobIds }` (`attendance:manage`).
    - `POST /attendance/manual-logs` `{employeeId, workDate, logs:[{at, type}], reason}` (`attendance:manage`; reason ≥ 10 chars; `assertUnlocked`; inserts MANUAL logs, adjustment rows, audit `attendance.manual_entry`, processes that day synchronously in the same request after commit).
    - `GET /me/attendance?from&to` (`self:attendance`): own records only, no other employee data.
- [ ] Tests first: G1/G7/G14 end-to-end through the DB; processing twice is a no-op (no rewritten rows, no duplicate audit); locked record untouched by `processRange`; manual entry on locked date → 409; `/me/attendance` IDOR test (employee B's id in query params is ignored); batched query count stays constant as employees grow (assert ≤ N queries for 10 vs 40 employees).
- [ ] Implement, OpenAPI, suite, commit.

### Task 7: Shared spreadsheet library and DTR templates/fixtures

**Files:**
- Move: `apps/api/src/modules/employee-imports/parse/*` → `apps/api/src/lib/spreadsheet/*` (update imports; employee-specific pieces — `template.ts`, employee aliases in `headers.ts` — stay in `employee-imports/parse/` or take a field list parameter)
- Create: `apps/api/src/lib/spreadsheet/datetime.ts`, `apps/api/src/modules/attendance-imports/parse/{fields.ts,templates.ts,normalize-a.ts,normalize-b.ts,index.ts}`, `packages/shared/src/dtr-imports.ts` (field definitions with aliases), `apps/api/tests/fixtures/dtr-contract.ts`, `apps/api/tests/fixtures/dtr-format-a.xlsx`, `apps/api/tests/fixtures/dtr-format-b.xlsx`, `apps/api/scripts/gen-dtr-fixtures.ts`
- Test: `apps/api/src/lib/spreadsheet/datetime.test.ts`, `apps/api/src/modules/attendance-imports/parse/normalize.test.ts`

**Interfaces:**
- Produces:
  - `detectHeader(sheets, fields: FieldDef[])` (generalized; the employee importer passes its own field list; behaviour for employees unchanged — Phase 3 tests must pass untouched apart from import paths).
  - `parseDateTimeCell(v, { format: DateTextFormat, date1904 }): {ok:true, value: LocalDateTime} | {ok:false, code:'INVALID_DATETIME'|'AMBIGUOUS_DATE'}`; `parseTimeCell(v): {ok:true, minutes:number} | {ok:false}` (Decision 17).
  - DTR field definitions: Format A `employeeNo` (required), `timestamp` (required), `logType`, `deviceId`; Format B `employeeNo`, `date`, `timeIn`, `timeOut` (all required), `breakMinutes`, `remarks`. Aliases include `Emp No`, `Employee ID`, `ID No.`, `AC-No.`, `User ID`, `Date/Time`, `Punch Time`, `Check Time`, `State`, `In/Out`, `Clock In`, `Clock Out`.
  - Templates `careview-dtr-raw-template.xlsx` and `careview-dtr-daily-template.xlsx` (doc 08 names) with an instructions sheet.
  - Fixture contract (single source for Tasks 9, 14): baseline employees reuse Phase 3 `0901–0905` plus a `0999` that never exists (unknown); range 2026-12-01..2026-12-15; Format A file with ~200 rows covering G1, G2, G3, G4, G5, G7 (one employee on an overnight schedule), G12, an unknown employee, a duplicate row in file, one row out of range, one ambiguous text date; exact expected import stats `{ total, valid, warning, invalid, duplicate, unknownEmployee, alreadyImported: 0 }` and expected record flags per (employee, date). Format B file of ~60 rows including `TIME_OUT_BEFORE_IN` on a day shift and a valid overnight row. The generator is seeded and committed; the contract file is the truth and the generator asserts against it.
- [ ] Tests first: Review Focus 4 (`excel datetime serial is Manila local`, `text datetime needs explicit format`); AM/PM times; employee-import suite still green after the move.
- [ ] Implement, regenerate fixtures, suite, commit.

### Task 8: DTR import API — upload, mapping, validate job, preview

**Files:**
- Create: `packages/validation/src/dtr-imports.ts`, `apps/api/src/modules/attendance-imports/{imports.routes.ts,imports.controller.ts,imports.service.ts,imports.repository.ts,validate-rows.ts,index.ts}`, `apps/api/src/jobs/handlers/dtr-import.ts`, `apps/api/src/db/migrations/0022-dtr-imports.ts`
- Modify: queues, handlers index, registry, app; `import_mapping_profiles.kind` CHECK widened to `('EMPLOYEE','DTR_A','DTR_B')` in 0022.
- Test: `apps/api/tests/dtr-import-validate.test.ts`

**Interfaces:**
- Consumes: spreadsheet library and DTR parse (Task 7), `filesService.store` (Phase 3, `requiresScan:false`, retention upload + 2 years), `resolveShifts` (Format B overnight rule), `periodsService.lockedDates`, Phase 3 employee lookup and status history (separated employees), mapping profile pattern from Phase 3.
- Produces:
  - Migration 0022 `attendance_import_batches` (plus the FK `raw_attendance_logs.batch_id → attendance_import_batches`): id, format CHECK IN ('A','B'), range_start, range_end (CHECK ≤ 31 days), file_id, file_sha256, original_name, status CHECK (same lifecycle as employee imports: `PARSED, MAPPED, VALIDATING, VALIDATED, CONFIRMED, COMMITTING, COMPLETED, FAILED, CANCELLED`), sheet_name, header_row, headers, column_mapping, date_format, mapping_profile_id, override_reason null, stats jsonb, error_report_file_id, validate_job_id, commit_job_id, uploaded_by, confirmed_by, confirmed_at, completed_at, version, audit cols; index (file_sha256).
  - 0022 `attendance_import_rows`: batch_id FK CASCADE, row_no, employee_no text, employee_id null, payload jsonb (normalized: logs `[{at,type,deviceId}]`, workDate, breakMinutes), status CHECK IN ('VALID','WARNING','INVALID','DUPLICATE'), issues jsonb, committed_at; UNIQUE (batch_id, row_no).
  - `QUEUES.dtrImport = 'dtr-import'`: `exclusive`, retryLimit 2, retryDelay 30, `expireInSeconds` 3600; payload `{batchId, step:'validate'|'commit'}`, singletonKey `batchId`.
  - Validation issue codes (doc 08 §6–7): `UNKNOWN_EMPLOYEE`, `EMPLOYEE_SEPARATED`, `INVALID_DATETIME`, `AMBIGUOUS_DATE`, `INVALID_TIME`, `TIME_OUT_BEFORE_IN`, `OUT_OF_RANGE`, `PERIOD_LOCKED`, `DUPLICATE_IN_FILE` (keep first, others `DUPLICATE`), `ALREADY_IMPORTED` (warning; skipped at commit), `INVALID_LOG_TYPE`, `PADDED`/`NUMERIC_EMPLOYEE_NO` (Phase 3 rule), `MISSING_TYPE` (warning).
  - Routes (all `attendance:import`):
    - `GET /attendance-imports/template?format=A|B`.
    - `POST /attendance-imports` multipart + `{format, rangeStart, rangeEnd}` → 201 `{batch, detection, sampleRows, profileApplied, duplicateFile: {batchId, code}|null}`. Same sha256 with overlapping range → `duplicateFile` set and confirm requires `overrideReason`.
    - `GET /attendance-imports`, `GET /attendance-imports/:id`.
    - `PUT /attendance-imports/:id/mapping`, `POST /attendance-imports/:id/validate` (202), `GET /attendance-imports/:id/rows?status&page`, `POST /attendance-imports/:id/cancel`, `GET /attendance-imports/:id/error-report` (audited download, Phase 3 B3 rule).
    - `GET /attendance-imports/:id/preview`: per-employee calendar strip for the range (doc 08 §8): for each matched employee and date, `complete | incomplete | missing | rest | holiday` computed by running the engine in memory on (stored logs + this batch's valid logs) without writing; plus the list of ambiguous days.
    - Mapping profiles: `GET/POST/DELETE /attendance-imports/mapping-profiles` scoped to kinds `DTR_A`/`DTR_B`.
  - Audit: `dtr.uploaded`, `dtr.mapped`, `dtr.validated`, `dtr.cancelled`, `dtr.error_report.downloaded`.
- [ ] Tests first: fixture contract stats exact for both formats; Review Focus 1 Format B rule; separated employee; ambiguous date without format; locked date row; preview strip for one employee matches expected flags.
- [ ] Implement, OpenAPI, suite, commit.

### Task 9: DTR import commit, re-link and acceptance

**Files:**
- Create: `apps/api/src/modules/attendance-imports/commit-rows.ts`
- Modify: imports service/controller/routes, `dtr-import` handler
- Test: `apps/api/tests/dtr-import-commit.test.ts`

**Interfaces:**
- Consumes: Task 8; `processRange` / job enqueue (Task 6); `periodsService.assertUnlocked`.
- Produces:
  - `POST /attendance-imports/:id/confirm` `{ reviewedWarnings: true, overrideReason?, version }` → 202 `{jobId}`; second confirm → `409 INVALID_STATE`; re-checks locked dates at commit (a period approved after validation turns those rows `PERIOD_LOCKED`, the rest commit).
  - Commit inserts logs in chunks of 500 with `INSERT … ON CONFLICT DO NOTHING` (Decision 15), counting `inserted` vs `alreadyImported`; inserts/updates declared breaks; stores unknown-employee rows as logs with `employee_id` NULL (doc 08 §5); then enqueues `attendance-process` for every matched employee over the batch range (Decision 11, all active employees in range). Final stats `{ ..., inserted, alreadyImported }`; status `COMPLETED`; audits `dtr.imported` with counts (doc 02 B3).
  - `POST /attendance/unmatched-logs/relink` (`attendance:manage`) `{ employeeNoRaw? }`: links NULL-employee logs whose `employee_no_raw` now matches an employee (the only permitted UPDATE on raw logs), audits `dtr.relinked`, enqueues processing. `GET /attendance/unmatched-logs` lists them grouped by employee number.
- [ ] Tests first (roadmap acceptance): `re-import creates zero new rows` (same file with override reason → inserted 0, records unchanged); overlapping file with 2 extra days inserts only those; crash after chunk 1 then retry → no duplicates; unknown employee logs stored then re-linked after creating employee `0999` → records appear; locked-period rows rejected; import → records match the fixture contract's expected flags.
- [ ] Implement, OpenAPI, suite, commit.

### Task 10: Discrepancy queue, resolutions, voids and period approval

**Files:**
- Create: `apps/api/src/modules/attendance/{discrepancies.service.ts,resolutions.service.ts}`, `packages/validation/src/discrepancies.ts`
- Modify: attendance routes/controller; payroll-periods routes/service
- Test: `apps/api/tests/attendance-discrepancies.test.ts`, `apps/api/tests/attendance-period-lock.test.ts`

**Interfaces:**
- Produces:
  - Discrepancy = a record in an OPEN (or no) period with status `PENDING_REVIEW`, or flag `OT_UNAPPROVED`, `NO_SCHEDULE`, `STRAY_LOG`, and no resolution that clears it; plus unmatched logs in range (count only). `GET /attendance/discrepancies?periodId|from&to&kind&branchId&page` (`attendance:read:all`) with counts by kind.
  - `POST /attendance/resolutions` `{employeeId, workDate, kind, reason}` (`attendance:manage`; kinds per Decision 4; reason ≥ 10; one per day — replacing needs `replace: true` and is audited with before/after); `DELETE /attendance/resolutions/:id` with reason.
  - `POST /attendance/log-voids` `{logId, reason}` and `DELETE /attendance/log-voids/:logId` with reason.
  - All of these: `assertUnlocked`, adjustment row, audit (`attendance.resolved`, `attendance.log_voided`, …), synchronous recompute of that day.
  - `POST /payroll-periods/:id/approve-attendance` `{version}` (`attendance:period:approve`): runs as a job on `attendance-process` (key `period:<id>`): it first runs `processRange` for the whole period so every record is current, then requires zero open discrepancies (else the job result is `{ code: "OPEN_DISCREPANCIES", counts }`) and zero unmatched logs in range unless `acceptUnmatched: true` with reason; sets `attendance_status = 'APPROVED'`, marks records `approved = true`, audits `payroll_period.attendance_approved`. Returns 202 `{jobId}`; the job result carries either `approved` or the blocking counts, and the period stays OPEN when blocked.
  - `POST /payroll-periods/:id/reopen-attendance` `{reason}` → OPEN, records `approved = false`, audit.
- [ ] Tests first: Review Focus 5 — `approved period is locked against every write path` (manual log, resolution, void, correction approval, import row, schedule override, recompute of schedule change leaves locked rows byte-identical); approve blocked with open discrepancies; approve succeeds after resolutions; reopen requires reason; G19/G20 through the API.
- [ ] Implement, OpenAPI, suite, commit.

### Task 11: Attendance correction requests

**Files:**
- Create: `apps/api/src/modules/attendance/corrections.service.ts`, `packages/validation/src/corrections.ts`
- Create: `apps/api/src/db/migrations/0023-attendance-corrections.ts` (the table below plus the FK `raw_attendance_logs.correction_request_id`)
- Modify: attendance routes/controller, migrations index
- Test: `apps/api/tests/attendance-corrections.test.ts`

**Interfaces:**
- Produces:
  - `attendance_correction_requests`: id, employee_id, work_date, current_snapshot jsonb, requested jsonb (`{logs:[{at,type}], note}` — the employee proposes the IN/OUT times that should exist), reason (10–500), file_id null (proof; ClamAV-scanned via Phase 3 files, pdf/jpg/png ≤ 5 MB), status CHECK IN ('PENDING','APPROVED','REJECTED','CANCELLED'), reviewed_by, reviewed_at, review_note, created_at; one PENDING per (employee, work_date).
  - Employee (`self:attendance`): `POST /me/attendance/corrections` (multipart optional proof; date must exist as own record or scheduled day, not locked, not in the future), `GET /me/attendance/corrections`, `POST /me/attendance/corrections/:id/cancel`, `GET /me/attendance/corrections/:id/proof` (own only, CLEAN only).
  - HR (`attendance:correction:approve`): `GET /attendance/corrections?status&page`, `GET /attendance/corrections/:id`, `GET /attendance/corrections/:id/proof` (audited), `POST /attendance/corrections/:id/approve` `{note?, version}` (re-checks lock; inserts `CORRECTION` logs for requested times, voids nothing automatically — the reviewer may void logs separately; adjustment rows; audit; recompute), `POST /attendance/corrections/:id/reject` `{note}` (note required).
  - Rejection/approval is visible to the employee (status + note). Notifications are Phase 9; no email.
- [ ] Tests first: IDOR (employee B cannot read, cancel or fetch proof of A's request; ids in body ignored); approve on locked date → 409; approver cannot be the requester's own user; approval produces logs and the day becomes OK; double approve → 409.
- [ ] Implement, OpenAPI, suite, commit.

### Task 12: Web — schedules, holidays, policies, pay rules and periods

**Files:**
- Create: `apps/web/src/features/attendance-setup/{SchedulesPage.tsx,ScheduleDialog.tsx,AssignmentsTab.tsx,OverridesTab.tsx,HolidaysPage.tsx,PoliciesPage.tsx,PayRulesPage.tsx,PeriodsPage.tsx,api.ts,*.test.tsx}`
- Modify: router, nav (Settings + Attendance groups per doc 09 §4.1), MSW handlers
- Test: component tests with MSW; `preloadPages` for every new lazy route (Phase 3 W1 pattern)

**Interfaces:**
- Schedules: list + dialog editing the 7 weekdays (or N rotation days) with rest-day toggles, times, break, break start, expected minutes (auto-suggested from times − unpaid break, editable), overnight shown as a badge when end ≤ start. Assignments tab with target picker (employee/department/branch), dates, anchor for rotating. Overrides tab per employee.
- Holidays: year calendar list, type badges (doc 09 §2.2), branch for LOCAL, source reference required for national types.
- Policies: version list, "New version" form, activate with confirm dialog (sensitive). Pay rules: DRAFT editor grid (day types × worked/not worked/OT/ND), prominent "NOT VALIDATED" banner on drafts, activate button disabled for the creator with an explanation.
- Periods: list/create/edit; attendance status badge; approve/reopen buttons arrive in Task 13.
- Gating via permissions from `/auth/me`; 409 domain codes shown as field or form errors (never silent).
- [ ] Tests first, implement, `pnpm --filter web test` + full suite 3× green, commit.

### Task 13: Web — DTR import wizard, records, calendar, discrepancies, manual entry

**Files:**
- Create: `apps/web/src/features/attendance/{DtrImportWizard.tsx,steps/*.tsx,RecordsPage.tsx,EmployeeAttendanceCalendar.tsx,RecordDrawer.tsx,DiscrepanciesPage.tsx,ResolveDialog.tsx,ManualEntryDialog.tsx,UnmatchedLogsPage.tsx,api.ts,*.test.tsx}`
- Modify: router, nav, MSW; reuse Phase 3 wizard primitives (stepper, mapping table, `useJobProgress`, `DownloadLink`) — extract shared pieces to `apps/web/src/components/import/` if they are employee-specific today.

**Interfaces:**
- Wizard per doc 09 §5.6: (1) Upload with format + range (+ duplicate-file warning and override reason field), (2) Map columns with saved profiles, (3) Validate (job progress), (4) Review: counts, issue tabs, per-employee calendar strip, (5) Confirm with "I reviewed N warnings" checkbox, (6) Results with link to the period's records. Times 24-hour in back office (doc 09).
- Records: dense table (36px rows) by period/range with status badges and flag chips, filters (branch, department, status, flag); row opens `RecordDrawer` showing shift snapshot, used/ignored logs (with reasons), adjustments history and resolution, with actions (manual entry, void log, resolve) gated by permission and disabled with a "Locked period" badge when approved.
- Employee calendar: month grid per employee with attendance badges (doc 09 §2.2).
- Discrepancies: queue grouped by kind with counts; resolve dialog (kind + reason ≥ 10); "Approve attendance" for the period shows the blocking counts from the approve job result (`OPEN_DISCREPANCIES`); reopen dialog with reason.
- Unmatched logs page with re-link action.
- [ ] Tests first, implement, full suite 3× green, commit.

### Task 14: Web — corrections inbox and employee "My attendance"

**Files:**
- Create: `apps/web/src/features/attendance/{CorrectionsInbox.tsx,CorrectionReviewDialog.tsx}`, `apps/web/src/features/me/{MyAttendancePage.tsx,MyCorrectionDialog.tsx,MyCorrectionsList.tsx}`, tests
- Modify: portal nav (doc 09 §5.4: Attendance tab), employee home "Today In/Out" and "This cutoff" tiles

**Interfaces:**
- HR inbox: pending list, review dialog showing current snapshot vs requested logs, proof download through `DownloadLink`, approve (optional note) / reject (note required).
- Employee: month calendar of own records (12-hour times, doc 09), own schedule and holidays, "Request correction" on a day (times + reason + optional proof upload), own request list with status/note, cancel while pending. Mobile-first, 44px targets.
- [ ] Tests first, implement, full suite 3× green, commit.

### Task 15: Demo data, e2e, docs and follow-ups

**Files:**
- Modify: the demo seeder (dev/test only, refused elsewhere) to add synthetic schedules (day 08:00–17:00, overnight 22:00–07:00, rotating 4-on-2-off), assignments for D0001–D0012, "DEMO" holidays, one OPEN period 2026-12-01..15, and a synthetic Format A file in `e2e/fixtures/`.
- Create: `e2e/attendance.spec.ts`, `docs/superpowers/phase-4-followups.md`; update `docs/runbooks/*` (attendance import, period approval/reopen, policy/pay-rule activation).
- Test: e2e.

**Interfaces:**
- e2e journeys (reuse `e2e/utils/auth.ts`; keep total sign-ins per minute under the rate limit):
  1. PO imports the Format A fixture through the wizard → results counts match the fixture contract → records page shows a `PENDING_REVIEW` day.
  2. PO resolves the discrepancies and approves the period's attendance → a manual entry on a date in that period is rejected with the "Locked period" message.
  3. Employee files a correction with a PDF proof (scanned CLEAN by real clamd) → HR approves → the employee sees the day as OK.
  4. IDOR: employee cannot open another employee's attendance or correction via URL.
  5. Re-import the same file with an override reason → results show 0 inserted.
- `phase-4-followups.md` lists every deferred, carried and triage item from the ledger, plus: biometric sample mapping (questionnaire 3.7), `employee_device_ids`, Format C, notifications for corrections, payroll-group-aware period exclusion (Phase 6), leave/OT inputs (Phase 5).
- [ ] Implement, `pnpm e2e` 2× green, full suite green, commit.

## Phase 4 acceptance (from spec 13)

- Golden attendance cases pass: duplicate scans (G2), missing OUT (G4), overnight (G7), multiple breaks (G5), rest day (G8/G9), holiday (G10/G11), unknown employee (Task 9) — engine unit tests per scenario (Tasks 2–3).
- Re-importing the same file creates zero new rows (Task 9 integration test, Task 15 e2e).
- Locked-period rows are rejected (Tasks 8–11, Task 10 lock test, Task 15 e2e).
- `pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` are all green.

## Open with HR (non-blocking)

No task is blocked. These answers only change data or add a follow-up:
- 3.1–3.6: workweek, shifts, grace, rounding, missing time-out, breaks → a new attendance policy version and schedules.
- 3.7: biometric brand/model and a one-week export (anonymized) → a mapping profile or a parser follow-up; whether the device uses HR's employee numbers (else `employee_device_ids`).
- 3.8: official business / field work recording → likely a resolution kind or a Phase 5 request type.
- 3.9: correction approver (HR only for now).
- 4.x: OT approval and premiums → Phase 5 / holiday pay rule version.
- 5.1–5.4: holidays, local holidays per branch, monthly-paid special-day treatment, DOLE prior-day rule.
