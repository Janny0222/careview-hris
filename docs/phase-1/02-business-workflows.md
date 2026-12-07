# B. Business Workflows — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval**

Conventions: **[HR]** HR/Super Admin · **[PO]** Payroll Officer · **[BK]** Bookkeeping Officer · **[EE]** Employee · **[SYS]** system/background job. Every arrow that changes money or master data writes an audit log entry.

---

## B1. Employee onboarding

```mermaid
flowchart TD
    A([New hire approved]) --> B[HR creates employee record<br/>personal + employment info]
    B --> C{Employee number unique?}
    C -- No --> B
    C -- Yes --> D[Assign branch, department, position,<br/>cost center, supervisor]
    D --> E[Set compensation:<br/>salary type, rate, effective date]
    E --> F[Enter government IDs<br/>SSS, PhilHealth, Pag-IBIG, TIN<br/>encrypted at rest]
    F --> G[Assign work schedule<br/>effective date]
    G --> H[Initialize leave balances<br/>ledger opening entries]
    H --> I[Upload 201 documents<br/>private storage]
    I --> J{Create portal account?}
    J -- Yes --> K[SYS creates user with Employee role,<br/>sends one-time activation link]
    J -- No --> L
    K --> L[Record status = Active / Probationary]
    L --> M[(Audit: employee.created,<br/>salary.created, schedule.assigned)]
    M --> N([Employee eligible for next payroll<br/>from date hired])
```

**Rules:** missing government IDs do not block creation but raise a payroll warning; salary is always an effective-dated `salary_history` row, never a mutable field.

---

## B2. Employee batch import (Excel/CSV)

```mermaid
flowchart TD
    A([HR downloads template]) --> B[HR fills and uploads XLSX/CSV]
    B --> C[SYS: file checks<br/>size, type, macro-free, hash]
    C --> D{Same file hash already imported?}
    D -- Yes --> D1[Warn: duplicate import<br/>show previous batch] --> Z([Stop or HR overrides with reason])
    D -- No --> E[SYS parses workbook<br/>detects sheet + header row]
    E --> F{Headers match template?}
    F -- No --> G[HR maps columns manually] --> H
    F -- Yes --> H[SYS validates every row<br/>required fields, formats, lookups,<br/>duplicate employee numbers in file and DB]
    H --> I[Preview: valid / invalid / new / update / duplicate]
    I --> J[HR picks mode:<br/>Create only · Update only · Create + Update]
    J --> K{Rows touch sensitive fields?<br/>salary, bank, gov IDs, status}
    K -- Yes --> L[HR must tick explicit confirmation<br/>per field group + enter reason]
    K -- No --> M
    L --> M[HR confirms import]
    M --> N[SYS job: write in transaction per chunk<br/>salary changes become new salary_history rows]
    N --> O[Import summary + downloadable error report]
    O --> P[(Audit: import batch, per-row results)]
```

---

## B3. DTR batch import

```mermaid
flowchart TD
    A([PO selects payroll period / date range]) --> B[Select format:<br/>A raw logs · B daily summary · C sheet per employee]
    B --> C[Upload file]
    C --> D[SYS: file checks + hash<br/>reject duplicate file for same range]
    D --> E[Detect headers → PO maps columns if needed]
    E --> F[Parse employee numbers as TEXT<br/>parse timestamps, Excel serial dates → Asia/Manila]
    F --> G[Match employee numbers to masterlist]
    G --> H{Unknown numbers?}
    H -- Yes --> H1[List in error report<br/>never auto-assigned]
    H --> I[Detect: duplicate scans, missing IN/OUT,<br/>invalid dates, overlaps, rows outside range,<br/>rows in LOCKED periods]
    I --> J[Preview with errors & warnings]
    J --> K{PO confirms?}
    K -- No --> Z([Discard batch])
    K -- Yes --> L[Store raw_attendance_logs immutable]
    L --> M[SYS job: attendance engine builds<br/>daily_attendance_records per employee/shift]
    M --> N[Ambiguous days → status Pending Review]
    N --> O[Import summary]
    O --> P[(Audit: dtr.imported)]
```

---

## B4. Attendance validation

```mermaid
flowchart TD
    A([Daily records generated]) --> B[Discrepancy queue:<br/>incomplete logs, pending review,<br/>unapproved OT, absent w/o leave]
    B --> C{Who resolves?}
    C -- Employee knows the fix --> D[EE files attendance correction<br/>with reason + optional proof]
    D --> E[HR reviews]
    E -- Approve --> F[SYS writes attendance_adjustment<br/>original record preserved]
    E -- Reject --> G[EE notified]
    C -- Data issue --> H[PO/HR: re-import or manual entry with reason]
    F --> I[Recompute that day]
    H --> I
    I --> J{All discrepancies in period resolved<br/>or explicitly accepted with reason?}
    J -- No --> B
    J -- Yes --> K[PO marks period attendance = Approved]
    K --> L([Period → Ready for Computation])
```

**Rule:** a missing log is never auto-converted into an unpaid absence; it stays *Pending Review* until a human decides.

---

## B5. Payroll computation

```mermaid
flowchart TD
    A([Period = Ready for Computation]) --> B[PO starts payroll run]
    B --> C[SYS acquires run lock<br/>one active computation per period]
    C --> D[Freeze inputs: attendance, leave, OT,<br/>salary rows, policy version,<br/>contribution + tax table versions]
    D --> E[For each eligible employee:<br/>payroll engine pure function]
    E --> F[Basic pay → attendance deductions →<br/>OT/holiday/rest-day/ND premiums →<br/>allowances → gross]
    F --> G[SSS / PhilHealth / Pag-IBIG<br/>monthly obligation, split per schedule]
    G --> H[Taxable compensation → withholding tax]
    H --> I[Loans & other deductions<br/>capped, never exceed balance]
    I --> J[Net pay + itemized lines<br/>+ input snapshot hash]
    J --> K[Validation warnings:<br/>negative net, big variance,<br/>missing IDs, missing salary…]
    K --> L[Save run version N<br/>status = Computed]
    L --> M{PO reviews.<br/>Issues?}
    M -- Fix inputs --> N[Correct attendance/config] --> B
    M -- Manual adjustment --> O[Adjustment with reason<br/>sensitive ones need HR approval] --> B
    M -- OK --> P([Submit for approval])
```

Recomputing a **draft** run creates a new run version; the previous version is retained, never overwritten.

---

## B6. Payroll approval (maker–checker)

```mermaid
stateDiagram-v2
    [*] --> Draft
    Draft --> AttendanceReview: PO opens period
    AttendanceReview --> ReadyForComputation: attendance approved
    ReadyForComputation --> Computing: PO runs
    Computing --> Computed: job finished
    Computing --> ReadyForComputation: job failed (no partial results kept)
    Computed --> Computing: PO recomputes (new version)
    Computed --> PendingApproval: PO submits
    PendingApproval --> ReturnedForCorrection: HR returns (reason required)
    ReturnedForCorrection --> Computing: PO fixes & recomputes
    PendingApproval --> Approved: HR approves (approver ≠ preparer)
    Approved --> Released: payslips released
    Released --> Paid: BK records disbursement
    Paid --> Closed: BK reconciles & closes
    Closed --> [*]
```

**Controls:**
- Approve button is rejected by the API if `approver_user_id = submitted_by_user_id` (overridable only by a configured "emergency approver" policy, logged with reason).
- From **Approved** onward the run is immutable. Corrections go through an **adjustment run** in a later period (or a reversal + re-run before release), never by editing.

---

## B7. Payslip release

```mermaid
flowchart TD
    A([Run = Approved]) --> B[PO generates payslips<br/>from run snapshot]
    B --> C[SYS job renders PDF per employee<br/>stores in private storage + checksum]
    C --> D[PO/HR previews sample payslips]
    D --> E{Release now or scheduled?}
    E -- Now --> F[HR releases]
    E -- Scheduled --> F2[SYS releases at set time<br/>e.g. pay date 08:00]
    F --> G[Status = Released<br/>EE notified in-app]
    F2 --> G
    G --> H[EE views / downloads / prints own payslip]
    H --> I[(Audit: payslip.released,<br/>payslip.viewed, payslip.downloaded)]
```

Employees never see drafts. Download URLs are short-lived signed API routes behind auth, never public links.

---

## B8. Bookkeeping

```mermaid
flowchart TD
    A([Run = Approved]) --> B[SYS builds payroll register<br/>+ cost center allocation]
    B --> C[SYS generates journal entry<br/>using chart-of-accounts mapping]
    C --> D{Debits = Credits?}
    D -- No --> E[Block + show mapping error] --> C
    D -- Yes --> F[BK reviews & posts entry internally<br/>status = Recognized]
    F --> G[BK exports to accounting system<br/>CSV/Excel — manual import]
    G --> H[Payment day: BK records disbursement<br/>per employee or batch, method, reference]
    H --> I{All net pay disbursed?}
    I -- Partial --> J[Track outstanding payroll payable]
    I -- Yes --> K[Run = Paid]
    K --> L[Remittances: record SSS/PhilHealth/<br/>Pag-IBIG/BIR payments vs payables]
    L --> M[Reconcile → Close period]
```

Recognition (expense + liabilities) and payment (cash out) are separate journal entries.
