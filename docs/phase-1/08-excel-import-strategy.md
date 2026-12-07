# H. Excel Import Strategy — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval** (templates will be adjusted once we see your actual Excel files and biometric export — see questionnaire)

## 1. Shared import pipeline

Employee and DTR imports use the same engine with different schemas:

```
upload → file checks → parse (stream) → header detection → column mapping → normalize → validate → preview
      → user confirms (mode + sensitive confirmations + reason) → background job writes in chunks → summary + error report
```

All stages persist to `*_import_batches` (status: `UPLOADED → PARSED → MAPPED → VALIDATED → CONFIRMED → PROCESSING → COMPLETED | FAILED | CANCELLED`) so a refresh or server restart resumes where it stopped.

## 2. Templates

All templates are XLSX with: a locked header row, an **Instructions** sheet, data-validation dropdowns (department, position, employment type…) populated from current master data at download time, and **every ID-like column pre-formatted as Text** so Excel keeps leading zeros.

### 2.1 Employee masterlist (`careview-employee-template.xlsx`)

| Column | Required | Format / rule |
|---|:-:|---|
| Employee Number | ✅ | Text; unique; trimmed; `^[A-Za-z0-9-]{1,20}$` (pattern configurable) |
| Last Name / First Name | ✅ | Text ≤ 100 |
| Middle Name, Suffix | | Text |
| Date of Birth | | Date; age 15–100 |
| Branch / Department / Position | ✅ | Must match existing code or name (case-insensitive) |
| Employment Type | ✅ | Regular, Probationary, Contractual, Part-time, Project-based, … |
| Employment Status | ✅ (create) | Active, On Leave, … |
| Date Hired | ✅ | Date |
| Salary Type | ✅ | Monthly / Daily / Hourly |
| Salary Rate | ✅ (create) | > 0, ≤ 2 decimals |
| Salary Effective Date | ✅ if Salary Rate given on update | Date |
| Payroll Group | ✅ | e.g. SEMI-MONTHLY-A |
| Company Email / Personal Email | | Valid email; company email unique |
| Mobile | | PH format `09XXXXXXXXX` or `+639XXXXXXXXX`, normalized to E.164 |
| SSS No. | | Text, 10 digits (dashes stripped) |
| PhilHealth No. | | Text, 12 digits |
| Pag-IBIG MID No. | | Text, 12 digits |
| TIN | | Text, 9–12 digits |
| Minimum Wage Earner | | Y/N |

### 2.2 DTR Format A — raw biometric logs (`careview-dtr-raw-template.xlsx`)

| Employee Number | Timestamp | Log Type | Device ID |
|---|---|---|---|
| 0001 | 2026-12-01 07:58:00 | IN | DEVICE-01 |

Log Type optional (IN/OUT/blank → inferred & flagged). Timestamps accepted as Excel date-time cells, ISO strings, or common `MM/DD/YYYY HH:mm` formats — format chosen explicitly in mapping when ambiguous (never guessed between DD/MM and MM/DD).

### 2.3 DTR Format B — daily summary (`careview-dtr-daily-template.xlsx`)

| Employee Number | Date | Time In | Time Out | Break Minutes | Remarks |
|---|---|---|---|---|---|
| 0001 | 2026-12-01 | 07:58 | 17:05 | 60 | |

Time Out earlier than Time In ⇒ treated as next day **only** if the employee's shift for that date crosses midnight; otherwise error.

### 2.4 DTR Format C — sheet per employee (post-MVP)

Each sheet must contain the employee number in a fixed, mapped cell (e.g. `B2`) or sheet name; rows follow Format B. Sheets without a reliably identifiable employee number are rejected, never guessed by name.

## 3. Header detection & column mapping

1. Scan first 20 rows of each sheet; header row = row with the most matches against known header **aliases** (e.g. `Emp No`, `Employee ID`, `ID No.` → Employee Number; `Date/Time`, `Punch Time` → Timestamp).
2. Show mapping UI with auto-matched columns + confidence; user fixes or ignores columns.
3. Mappings can be **saved as a profile** (e.g. "ZKTeco export – Branch A") and auto-applied next time when headers match.

## 4. Normalization rules

| Value | Rule |
|---|---|
| Employee number | Read the **cell's formatted text**, not its numeric value; trim; uppercase. If the cell is numeric (leading zeros lost in source), apply the configured zero-pad length **only if** configured and flag as `PADDED` warning. |
| Excel serial dates | Convert using the 1900 date system (respect workbook `date1904` flag); interpret as **Asia/Manila local time** |
| Text dates | Explicit format from mapping; reject ambiguous |
| Money | Strip `₱`, commas; must parse to ≤ 2 decimals; stored as string → Decimal |
| IDs (SSS, TIN…) | Strip spaces/dashes; validate length/digits; store encrypted |
| Formula cells | Use cached result value only; ExcelJS never evaluates formulas or runs macros; `.xlsm/.xls` rejected |
| Strings | Trim, collapse whitespace, Unicode NFC (handles ñ correctly) |

## 5. Employee number matching

- DTR rows are matched **only by exact employee number** against `employees.employee_no` (and an optional `employee_device_ids` alias table if a biometric device uses its own user IDs — confirm).
- **Never by name.** Unknown numbers go to the error report with row numbers; raw rows are still stored with `employee_id = NULL` so they can be re-linked after HR fixes the masterlist, without re-uploading.
- Archived/separated employees: logs dated after separation date ⇒ error.

## 6. Duplicate detection

| Level | Check | Outcome |
|---|---|---|
| File | SHA-256 of file already imported for overlapping range | Block; override needs reason |
| Row within file | Same employee + same timestamp (+ type) | Keep first, mark others `DUPLICATE_IN_FILE` |
| Row vs database | Unique key on `raw_attendance_logs` | Skip as `ALREADY_IMPORTED` (idempotent) |
| Near-duplicate scans | Same employee, same type, within `duplicate_scan_seconds` | Kept as raw, ignored by attendance engine with reason |
| Employee import | Duplicate employee number in file | Both rows invalid |
| Employee import | Same SSS/TIN as another employee | Error (HMAC lookup) |
| Locked period | Row date inside approved payroll period | Rejected `PERIOD_LOCKED` |

## 7. Validation output & error handling

Each row gets a status (`VALID`, `WARNING`, `INVALID`, `DUPLICATE`, `SKIPPED`) and messages with codes:

```
Row 14 · Employee Number "0123" · ERROR UNKNOWN_EMPLOYEE · Employee number not found in masterlist
Row 22 · Time Out · ERROR INVALID_TIME · "25:10" is not a valid time
Row 31 · WARNING MISSING_OUT · No OUT log for 2026-12-03 shift 08:00–17:00
```

The **error report** is an XLSX copy of the original rows plus `Status`, `Error Codes`, `Messages` columns — users fix and re-upload just the failed rows. All values written into generated spreadsheets are **escaped against formula injection** (cells starting with `= + - @ \t \r` are prefixed with `'`).

## 8. Preview

Before confirm, the user sees:
- Counts: total / valid / warnings / invalid / duplicates / new / update / unknown employees
- Employee import: per-row diff for updates (old → new), with sensitive fields highlighted and requiring a separate confirmation checkbox + reason
- DTR import: per-employee calendar strip for the range (✓ complete, ⚠ incomplete, ✕ missing), plus a list of ambiguous days

## 9. Import modes (employee)

| Mode | New employee numbers | Existing employee numbers |
|---|---|---|
| Create only | created | skipped (`EXISTS`) |
| Update only | skipped (`NOT_FOUND`) | updated (non-empty cells only; empty cell ≠ clear) |
| Create + update | created | updated |

Sensitive fields (salary, bank, government IDs, employment status) are **not updated** unless the user ticks the corresponding group. Salary updates always create a new `salary_history` row with the row's effective date; an effective date inside a locked period is rejected.

## 10. Background processing & limits

- Limits: 10 MB per file, 50,000 rows (configurable); `.xlsx` and `.csv` only; MIME + magic-byte check.
- Parsing uses ExcelJS **streaming reader**, so memory stays flat.
- Small files (< 2,000 rows) validate inline for instant preview; larger files validate in a job with progress.
- Writes run in a pg-boss job, committed in chunks of 500 rows per transaction; each chunk is idempotent (upsert by natural key), so a crashed job can be retried safely.
- After a DTR import, `attendance-process` jobs run per affected employee/range.

## 11. Audit trail

- `*_import_batches` keeps: uploader, file (private storage, retained 2 years), hash, mapping used, mode, confirmations + reason, counts, timings.
- Per-row results are stored (`import_rows` with batch_id, row_no, status, messages, resulting entity id).
- Audit log entries: `import.uploaded`, `import.confirmed`, `import.completed`, plus per-entity `employee.created/updated`, `salary.created` with the batch id as correlation id.
