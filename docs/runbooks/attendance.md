# Attendance runbook (Phase 4)

Procedures for the people who run attendance day to day. Everything described here is in the web
app; permissions are noted per task. Times are Asia/Manila. Nothing in this runbook needs a
database session.

## 1. Import a DTR file

Who: a user with `attendance:import` (Payroll Officer, Super Admin). Page: Attendance, Import DTR.

1. Choose the format: A (one row per punch: employee number, date/time, optional IN/OUT) or B
   (one row per employee per day: time in, time out, optional break minutes). Enter the first and
   last date the file covers (both included, at most 62 days).
2. Upload the `.xlsx` or UTF-8 `.csv`. The header row and columns are detected; fix the mapping
   if a required column is not found, and pick the date format used by text dates. A mapping can
   be saved as a profile for the next file.
3. If the same file was already imported for an overlapping range, the page says so and asks for
   an override reason. The reason is kept in the audit log. Logs that are already stored are
   skipped either way, so re-importing never duplicates a log.
4. Validate (a background job), then read the Review step. These are **row counts**: valid,
   warnings, errors, duplicates, unknown employees, already imported. Error rows are skipped;
   download the error report from the Results step if rows were rejected. Rows for an employee
   number nobody holds are stored as unmatched logs and can be linked later (Attendance,
   Unmatched logs) once the employee exists.
5. Confirm. The commit runs as a job, then every active employee's days in the range are
   processed. The Results step shows the row counts and, separately, the **log counts**: inserted,
   already stored, linked, superseded, restored. A re-import of the same file should show 0
   inserted.
6. Open Attendance records for the range. Days that need a decision are "Needs review".

Notes: a Format B re-export that changes a day's times supersedes the old summary logs (they are
voided with the reason "superseded by batch ...") and restores them if the old times come back.
Dates in an approved (locked) period are not changed by an import; reopen the period first.

## 2. Resolve discrepancies and approve a period

Who: resolving needs `attendance:manage`; approving or reopening needs `attendance:period:approve`
(Payroll Officer, Super Admin). Page: Attendance, Discrepancies.

1. Pick the payroll period. The tiles count the open items by kind (needs review, unapproved OT,
   no schedule, stray log) plus unmatched logs.
2. For each day choose Resolve: Accept as is, Mark absent, Excused, or Accept unapproved OT, with
   a reason of at least 10 characters. Use Review to see the logs behind the day. Manual entries
   and voids are on the record drawer. A void reason may not start with "superseded by batch ".
3. Approve attendance. The approval is a background job: it processes the whole period, then
   locks it. It can answer:
   - **Blocked by open discrepancies**: resolve the listed counts first. Unmatched logs can be
     re-linked, or accepted at approval with a reason.
   - **Blocked: days without an attendance policy**: no ACTIVE attendance policy covers those
     days; activate one (section 3) and approve again.
   - **Records are changing**: something is still writing to the period (an import or a recompute);
     wait a moment and approve again.
   - **Attendance approved**: the records are locked.
4. A locked period refuses manual entries, voids, resolutions, corrections, imports and schedule
   overrides on its dates with "409 PERIOD_LOCKED"; records show a "Locked period" badge.

### Reopen a period

Page: Discrepancies, Reopen attendance (or the Payroll periods page). Enter the reason; it is
audited. Reopening unlocks the records so they can be corrected and the period approved again.
Only reopen before payroll has consumed the period; once a payroll run uses it, the payroll
runbook (Phase 6) governs.

## 3. Activate an attendance policy or a holiday pay rule

Who: `attendance_policy:manage` for policies; `holiday_pay_rule:manage` for pay rules (a second
person for any DRAFT someone created or edited; see the caveat on the seeded DRAFT below).

**Attendance policy** (Administration, Attendance policies): create a new version (label, grace,
late and rounding rules, duplicate-scan window, minimum OT, attribution tolerance, OT tail, night
differential window, normal day minutes), then Activate. Activating an open-ended version closes
the previous open-ended one the day before its start (`valid_to = valid_from - 1`) in the same
transaction and recomputes the unlocked records it governs; a bounded version inside an
open-ended active one is refused (`POLICY_OVERLAP`). Locked periods are never recomputed. The
seeded v1 is a neutral default pending HR's answers (questionnaire sections 3.1-3.6); enter their
answers as a new version, never by editing history.

**Holiday pay rule** (Administration, Holiday pay rules): statutory pay multipliers are never
seeded as active. A DRAFT is created and edited by one person and activated by a different
person who confirms the source reference: the activator must be neither the creator nor any
editor (`SAME_AUTHOR` otherwise), must enter a new source reference of at least 10 characters
that is not the "NOT VALIDATED" marker, and must tick that they verified it against the source.
Activation closes the previous open-ended ACTIVE version. Retire a version to stop using it.

Caveat, the seeded DRAFT (v1): it was created by the migration, so it has no creator
(`created_by` is NULL) and no editors. The maker-checker rule therefore excludes nobody, and a
single person with `holiday_pay_rule:manage` can activate it unedited (the new source reference
and the verification tick are still required). There is no second-person guarantee for it. Until
Phase 6 requires a creator, have one person edit the seeded DRAFT (or create a new DRAFT with
HR's validated multipliers) and a different person activate it.

## 4. Demo and test data

`pnpm db:seed:demo` adds synthetic schedules (day 08:00-17:00, overnight 22:00-07:00, rotating
4 on 2 off), their assignments, "DEMO" company holidays and one OPEN period (DEMO-2026-12-A,
2026-12-01 to 15). It refuses `NODE_ENV=production`. `pnpm e2e` resets the demo attendance state
for that range first (`pnpm --filter @careview/api db:reset:demo-attendance`, also production
refused); that reset deletes imported demo logs and is for demo and test databases only.
