# I. UI/UX Design — Careview HRIS (Phase 1)

> Status: planning draft. No application code exists yet.
> Companion prototype: [`prototype/index.html`](./prototype/index.html) (static, open it in any browser).
> All names, figures, and company details here and in the prototype are fictional.
> Payroll figures are **sample data — statutory settings not validated**.

---

## 1. Design direction

**Name of the direction: "Ledger clarity."** Careview is a working tool that people use every day. It moves real money every cutoff. The interface should feel like a well-kept ledger in a modern enterprise app: cool paper, indigo ink, a deep navy frame, and numbers you can audit at a glance. That means calm surfaces, dense but legible tables, and one signature element.

**The signature element is the computation trail.** Wherever Careview shows a computed peso amount (payslip line, payroll row, approval total), the user can expand it into a vertical *rail*: source → rate → quantity → formula → result, with each step linked to where its input came from (DTR import, compensation record, statutory table version). The product's promise is "you can see how every peso was computed," and the UI shows that promise directly. Everything around it stays quiet.

### 1.1 Design principles

1. **Every number can be traced.** No computed amount appears without a way to reach its breakdown. Totals link to rows, and rows link to calculation steps.
2. **State is always visible.** Payroll status, attendance validity, and approval ownership show as labeled badges (icon + text, never color alone), always in the same place.
3. **Density where people work, calm where people glance.** Payroll and DTR tables are dense (36px rows, compact mode 32px). Dashboards and the employee portal breathe more.
4. **Nothing decorative touches money.** Payroll, attendance, and financial tables get no glass, gradients, 3D, or ambient motion. Figures use Geist Mono with tabular numerals and are right-aligned.
5. **The role decides the workspace.** Each role lands on its own dashboard and sees only the navigation it can use. Hidden is better than disabled, except for maker-checker rules, where a disabled control comes *with the reason*.
6. **Irreversible steps take two moves.** Compute, Submit, Approve, Release, and Mark as paid each need an explicit confirmation that restates the impact (count of employees, net total, period).
7. **Mobile first for employees, desktop first for back office.** The employee portal is designed at 360px first. Payroll processing is designed at 1440px first and stays usable down to 1024px. Below that, it becomes read-only and shows a notice.
8. **Errors give directions.** "Row 214: time-out is earlier than time-in (08:02 → 07:55). Fix it in the source file or mark it for manual entry." Never just "Invalid data."

---

## 2. Design tokens

Tokens are CSS custom properties consumed by Tailwind (`theme.extend` maps to `hsl(var(--token))` per the shadcn convention). Names are semantic, so components never reference raw hex.

### 2.1 Color: brand and neutrals

| Token | Light | Dark | Use |
|---|---|---|---|
| `--primary` | `#4F46E5` | `#6366F1` (fills) / `#A5B4FC` (text) | Primary actions, active nav, focus ring |
| `--primary-strong` | `#4338CA` | `#4F46E5` | Hover/pressed primary |
| `--primary-soft` | `#EEF2FF` | `#1E1B4B` | Selected rows, active chips |
| `--frame` | `#0F172A` | `#0A1020` | Sidebar background (the navy frame) |
| `--accent` | `#14B8A6` (fills) / `#0F766E` (text) | `#2DD4BF` | Secondary highlight: trail connectors, "new" markers, employee portal accents |
| `--bg` | `#F8FAFC` | `#0F172A` | App background |
| `--surface` | `#FFFFFF` | `#151E33` | Cards, tables, drawers |
| `--surface-2` | `#F1F5F9` | `#1C2740` | Table headers, insets, zebra |
| `--border` | `#E2E8F0` | `#26334F` | Hairlines |
| `--border-strong` | `#CBD5E1` | `#34446A` | Inputs, dividers that matter |
| `--text` | `#0F172A` | `#E2E8F0` | Body text |
| `--text-muted` | `#475569` | `#94A3B8` | Secondary text (≥ 4.5:1 on both surfaces) |
| `--text-faint` | `#64748B` | `#7C8BA5` | Captions only, never critical info |

**Deviations from the owner palette (and why):**
- Success `#10B981`, Warning `#F59E0B`, Error `#EF4444`, and Teal `#14B8A6` are kept as **fill/icon** colors, but they fail WCAG AA as text on white (about 2.5:1, 2.1:1, 3.8:1, and 2.5:1). Text and badge labels use darker steps from the same hues: `#047857`, `#B45309`, `#DC2626`, `#0F766E`.
- In dark mode, primary text/links use `#A5B4FC`, because `#4F46E5` on navy is about 3:1. Filled primary buttons in dark mode use `#6366F1` with white text, which works for 14px semibold button labels. For small text on that fill, we fall back to `#4F46E5`.
- The dark background is the owner's Deep Navy `#0F172A` itself rather than a neutral black, so the brand frame carries into dark mode. The sidebar goes one step darker (`#0A1020`) to keep the frame distinct.

### 2.2 Color: semantic status

Every status renders as `StatusBadge` = dot/icon + label + tone. Tones:

| Tone | Light fill / text | Dark fill / text | Icon (Lucide) |
|---|---|---|---|
| `neutral` | `#F1F5F9` / `#334155` | `#1C2740` / `#CBD5E1` | `circle-dashed` |
| `info` | `#EEF2FF` / `#4338CA` | `#1E1B4B` / `#A5B4FC` | `loader` / `info` |
| `progress` | `#F0FDFA` / `#0F766E` | `#042F2E` / `#5EEAD4` | `refresh-cw` |
| `success` | `#ECFDF5` / `#047857` | `#052E25` / `#6EE7B7` | `check-circle-2` |
| `warning` | `#FFFBEB` / `#B45309` | `#3A2A07` / `#FCD34D` | `alert-triangle` |
| `danger` | `#FEF2F2` / `#B91C1C` | `#3B1111` / `#FCA5A5` | `x-octagon` |
| `locked` | `#F8FAFC` / `#475569`, dashed border | `#151E33` / `#94A3B8` | `lock` |

**Payroll run status mapping**

| Status | Tone | Icon | Who acts next |
|---|---|---|---|
| Draft | neutral | `file-pen` | Payroll Officer |
| Attendance Review | info | `calendar-check` | Payroll Officer |
| Ready for Computation | info | `play-circle` | Payroll Officer |
| Computing | progress (animated spinner, static if reduced motion) | `loader` | System |
| Computed | progress | `calculator` | Payroll Officer |
| Pending Approval | warning | `hourglass` | HR / Super Admin |
| Returned for Correction | danger | `undo-2` | Payroll Officer |
| Approved | success | `badge-check` | Payroll Officer (release) |
| Released | success | `send` | Bookkeeping (mark paid) |
| Paid | success, solid | `wallet` | Bookkeeping (close) |
| Closed | locked | `lock` | — |

**Attendance / DTR mapping:** Present (success), Late / Undertime (warning), Absent (danger), On leave (info), Rest day (neutral), Holiday (progress/teal tone, `calendar-heart`), Missing punch (danger, `clock-alert`), Unapproved OT (warning, `timer`).

### 2.3 Typography

| Family | Role | Settings |
|---|---|---|
| **Plus Jakarta Sans** | Page titles, section headings, stat tile values that are counts (not money) | 600–700, letter-spacing −0.01em to −0.02em at ≥ 24px |
| **Inter** | All UI text, tables, forms | 400/500/600; `font-feature-settings: "cv11", "ss01"`; `tnum` on numeric table cells |
| **Geist Mono** | Every peso amount, hours, rates, employee numbers, IDs | 400/500; `font-variant-numeric: tabular-nums slashed-zero` |

Scale (1.2 minor third, rem based, 16px root):

| Token | Size / line height | Use |
|---|---|---|
| `display` | 36 / 40, Jakarta 700 | Employee portal net pay hero, approval net total |
| `h1` | 28 / 34, Jakarta 700 | Page title |
| `h2` | 22 / 28, Jakarta 600 | Section title, drawer title |
| `h3` | 18 / 24, Jakarta 600 | Card title |
| `body` | 14 / 20, Inter 400 | Default UI text (back office) |
| `body-lg` | 16 / 24, Inter 400 | Employee portal body |
| `small` | 13 / 18, Inter 500 | Table cells (dense), helper text |
| `caption` | 12 / 16, Inter 500 | Badges, axis labels, timestamps |
| `money-lg` | 28 / 32, Geist Mono 500 | Stat tile currency |
| `money` | 14 / 20, Geist Mono 400 | Table currency |

Rules: sentence case everywhere, with no all-caps labels. The peso sign always sits outside the tabular column in tables (column header says "Net pay (₱)"). Tiles and payslips use `₱14,752.52`. Negative amounts use a minus sign `−₱137.93`, not parentheses, plus a muted red text color, so the sign is visible without color. Dates use `Nov 16–30, 2026`. Times use 24-hour format in DTR (`08:02`) and 12-hour in the employee portal (`8:02 AM`). The timezone is always Asia/Manila. Labels say "PHT" only where a timestamp could be ambiguous (audit log).

### 2.4 Spacing, radius, elevation

- **Spacing:** 4px base. Scale `0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 64`. Card padding 20 (desktop) and 16 (mobile). Table cell padding 12 horizontal, 8 vertical (dense: 6).
- **Radius is part of the hierarchy, not one value for everything:**
  `--radius-xs 4px` badges, chips, table row focus; `--radius-sm 6px` inputs, buttons; `--radius-md 10px` cards, table containers; `--radius-lg 16px` bento tiles, drawers, dialogs; `--radius-xl 24px` employee portal hero card, phone sheets. Data marks in charts use 4px.
- **Elevation:** at most three levels, all with a tinted (navy) shadow, never grey-black.
  - `e0` flat + 1px border (tables, most cards)
  - `e1` `0 1px 2px rgb(15 23 42 / .06), 0 2px 8px rgb(15 23 42 / .04)` (hover-lifted tiles, sticky headers)
  - `e2` `0 12px 32px rgb(15 23 42 / .14)` (popovers, drawers, dialogs, command palette)
  - Dark mode replaces shadows with a 1px `--border-strong` top highlight plus a stronger surface step.

### 2.5 Glass usage rules (contextual glassmorphism)

Glass = `background: color-mix(in srgb, var(--surface) 72%, transparent); backdrop-filter: blur(14px) saturate(140%); border: 1px solid color-mix(in srgb, var(--border) 60%, transparent)`.

| Allowed | Why |
|---|---|
| Top bar *after scroll* (content passes underneath) | Keeps context without a hard cut |
| Command palette and its scrim | Floating, transient layer |
| Employee mobile bottom nav | Floats over scrolling content |
| Sticky approval action bar | Signals "this floats above the data" |
| Employee portal hero (net pay card) on its indigo field | The one celebratory surface for employees |

| Never | Why |
|---|---|
| Payroll tables, DTR tables, calculation breakdowns, payslips, journal entries | Legibility and audit trust beat aesthetics |
| Form inputs | Contrast must stay predictable |
| Any surface under `prefers-reduced-transparency: reduce` or `forced-colors: active` | Falls back to solid `--surface` |

---

## 3. Component hierarchy

```
Layer 1: Primitives (shadcn/ui, restyled with tokens)
  Button, Input, Select, Combobox, Checkbox, RadioGroup, Switch, Textarea,
  Dialog, AlertDialog, Sheet (drawer), Popover, Tooltip, DropdownMenu,
  Tabs, Accordion, Badge, Avatar, Skeleton, Toast (sonner), Command (cmdk),
  Calendar/DatePicker, Breadcrumb, Separator, ScrollArea, Progress

Layer 2: App components (src/components/app/*)
  Data       DataTable (TanStack: sort, filter, column visibility, pinning,
             row selection, virtualized ≥ 200 rows, sticky header + totals row)
             MoneyCell, HoursCell, EmployeeCell (avatar + name + emp no.)
             FilterBar (period, branch, department, status; one row)
  Status     StatusBadge, RunStatusTimeline, MakerCheckerChip
  Metrics    StatTile, TrendTile (sparkline), BentoGrid, ChartCard (Recharts)
  Payroll    PeriodPicker, PayrollStepper, CalculationBreakdown (the trail),
             VarianceTable, WarningList, ApprovalBar, ConfirmImpactDialog
  Import     ImportWizard (Dropzone, ColumnMapper, ValidationSummary,
             IssueTable, DiscrepancyReview, ImportResult)
  People     EmployeeDrawer, ProfileHeader, MaskedField (reveal w/ audit),
             HistoryTimeline, DocumentList
  Payslip    PayslipView (web), PayslipSheet (A4 print layout mirror)
  Shell      AppShell, Sidebar, TopBar, CommandPalette, NotificationCenter,
             ProfileMenu, ThemeToggle, RoleGate, EmptyState, ErrorState

Layer 3: Feature screens (src/features/*)
  dashboard/hr, dashboard/payroll, dashboard/bookkeeping, portal/*,
  employees/directory, attendance/import, payroll/runs/:id (workspace),
  payroll/runs/:id/approve, reports/*, settings/*
```

Key component contracts:

- **`MoneyCell`** takes `value: string` (a decimal string from the API, never a float). It formats with `Intl.NumberFormat('en-PH', { minimumFractionDigits: 2 })`, renders in Geist Mono, right-aligns, and shows a minus sign plus a `--danger-text` color for negatives.
- **`CalculationBreakdown`** takes `lines: { label, source: { kind: 'dtr'|'compensation'|'statutory'|'manual'|'loan', ref, version? }, rate, qty, unit, formula, result }[]`. It renders the rail: a 2px teal connector, a node per line, and a final node with the result. Each `source` is a link (for example, "DTR import #A-1182, row 37", or "SSS table v2026.1 (not validated)"). The component has no actions; it is read-only by design.
- **`StatusBadge`** is the only way to render a status. It takes `kind: 'payroll'|'attendance'|'import'|'leave'` plus `value`, and maps them to tone and icon from §2.2.
- **`MaskedField`** shows `•••• •••• 4821` by default. The Reveal control appears only for HR/Super Admin, requires a reason (picked from a list), and writes an audit log entry. The value auto-hides again after 30s.
- **`ConfirmImpactDialog`** restates the action in a sentence ("Submit payroll PR-2026-11B for approval: 148 employees, net ₱2,572,232.25, Nov 16–30, 2026"). The confirm button repeats the verb ("Submit for approval").

---

## 4. App shell

```
┌────────┬───────────────────────────────────────────────────────────────┐
│ ◆ CV   │ Payroll / Runs / PR-2026-11B        [⌕ Search  ⌘K]  🔔3  ◐  (MT)│
│        ├───────────────────────────────────────────────────────────────┤
│ ⌂ Home │                                                               │
│ 👥 Emp │   Page title                               [Secondary] [Primary]│
│ 🕑 Att │   Subtitle / status badge                                      │
│ ₱ Pay  │  ┌──────────────────────────────────────────────────────────┐ │
│ 📄 Rep │  │                    page content                          │ │
│        │  └──────────────────────────────────────────────────────────┘ │
│ ──     │                                                               │
│ ⚙ Set  │                                                               │
│ « Hide │                                                               │
└────────┴───────────────────────────────────────────────────────────────┘
```

- **Sidebar:** 256px expanded and 72px icon-only. In icon-only mode, each item has a tooltip on hover/focus. The collapsed state persists per user in `localStorage`. The navy frame (`--frame`) is used in both themes. The active item gets an indigo left rule (3px) and a `primary-soft` background at 12% opacity. Groups have quiet, sentence-case headings. Branch switcher at top: "All branches" or a single branch, which filters every screen.
- **Top bar:** 56px. Breadcrumbs on the left (the last crumb is the page, not a link). On the right: global search field (opens the command palette), notification bell with an unread count, theme toggle (Light / Dark / System), and profile menu (name, role, branch, "Switch role" only if the user has several roles, Sign out). After 8px of scroll, the bar becomes glass with an `e1` shadow.
- **Command palette (⌘K / Ctrl+K):** groups for Navigate, Employees (search by name or emp no. "0007"), Payroll runs, and Actions ("Import DTR", "Start payroll run", "Download payslip"). Results respect the role. Recent items come first.
- **Notification center:** a Sheet from the right. Tabs: All / Approvals / System. Each item has an actor, an action, an object link, and a relative time with the absolute PHT time in a tooltip. Approval items show inline "Review" buttons (they open the approval screen and never approve from the list).
- **Breadcrumbs:** these mirror the route. On mobile, they collapse to a back arrow plus the parent name.

### 4.1 Role-based navigation

| Group / item | HR / Super Admin | Payroll Officer | Bookkeeping | Employee (portal) |
|---|:-:|:-:|:-:|:-:|
| Home (role dashboard) | ✓ | ✓ | ✓ | ✓ Home |
| Employees: directory, onboarding, documents | ✓ | view (pay-relevant fields) | — | — |
| Attendance: DTR imports, schedules, leave approvals | ✓ | ✓ imports | — | My attendance |
| Payroll: runs, approvals | ✓ approve | ✓ prepare | view totals; act on Released+ | My payslips |
| Payroll: adjustments, loans | ✓ | ✓ | — | My loans (read) |
| Accounting: journal entries, remittances, bank file | view | — | ✓ | — |
| Reports | ✓ all | payroll registers | cost & remittance | — |
| Leave | approve | — | — | Request leave |
| Settings: company, branches, statutory tables, users & roles, audit log | ✓ | statutory (view) | — | Profile |

The **Employee** role never sees the back-office shell. It gets the portal shell (§5.4).

---

## 5. Key screen layouts

### 5.1 HR dashboard (bento)

A 12-column grid with 16px gaps. Tiles come in four sizes (S 3 cols, M 4, L 6, XL 8). The grid encodes priority: the action tile (what needs me now) is the largest and comes first.

```
┌─────────────────────────────────┬──────────────────────┐
│ Needs your decision (XL)        │ Headcount (M)        │
│ ● PR-2026-11B Pending approval  │ 148  active          │
│   148 emp   ₱2,572,232.25 net   │ Makati 76 ▇▇▇▇▇▇▇▇   │
│   [Review payroll]              │ Cebu   44 ▇▇▇▇▇      │
│ ● 6 leave requests  ● 2 docs    │ Davao  28 ▇▇▇        │
├───────────────┬─────────────────┼──────────────────────┤
│ Present today │ Late today (S)  │ Payroll cost trend   │
│ 131 / 148 (S) │ 9               │ (M) 6 cutoffs, line  │
├───────────────┴─────────────────┼──────────────────────┤
│ People events (L)               │ Compliance (L)       │
│ Probation ends: 3  Contracts: 2 │ Remittance due dates │
│ Birthdays this week: 4          │ SSS / PHIC / HDMF    │
└─────────────────────────────────┴──────────────────────┘
```

### 5.2 Payroll dashboard

```
┌ Current run: PR-2026-11B  [Pending approval]  Nov 16–30, 2026 ─────────┐
│ RunStatusTimeline: Draft ✓ Att.review ✓ Ready ✓ Computed ✓ ▸Pending…   │
└────────────────────────────────────────────────────────────────────────┘
┌ DTR imports this cutoff ──────┐ ┌ Exceptions ──────┐ ┌ Next cutoff ───┐
│ Makati ✓  Cebu ⚠ 12  Davao ✓  │ │ 4 unapproved OT  │ │ Dec 1–15       │
│ [Import DTR]                  │ │ 2 missing punch  │ │ Pay date Dec 20│
└───────────────────────────────┘ └──────────────────┘ └────────────────┘
┌ Recent runs (DataTable) ──────────────────────────────────────────────┐
│ Run        Period        Emp  Net (₱)        Status      Prepared by  │
└───────────────────────────────────────────────────────────────────────┘
```

### 5.3 Bookkeeping dashboard

Focus: released payroll turned into accounting entries and remittances. Bookkeeping acts only on runs at Released or later; a run still Pending approval shows as a read-only total with no journal yet. (The prototype shows PR-2026-11A, released, while PR-2026-11B waits for HR.)

```
┌ Payroll cost by branch (bar) ─┐ ┌ Remittances due ────────────────────┐
│ Makati ▇▇▇▇▇▇▇▇ 1,598,402.10  │ │ SSS Nov   ₱486,000.00  due Dec 15  │
│ Cebu   ▇▇▇▇▇ 893,117.85       │ │ PhilHealth ₱235,200.00 due Dec 15  │
│ Davao  ▇▇▇ 604,695.65         │ │ Pag-IBIG  ₱58,800.00   due Dec 15  │
└───────────────────────────────┘ └────────────────────────────────────┘
┌ Journal entry: PR-2026-11A (balanced ✓) ─────── [Export CSV] [Mark paid]┐
│ Account                        Debit (₱)         Credit (₱)             │
│ Salaries and wages             3,096,215.60                             │
│ Employer contributions           397,800.00                             │
│ Payroll payable (net)                            2,498,410.90           │
│ ... SSS / PhilHealth / Pag-IBIG / WHT / loans payable                    │
│ Totals                         3,494,015.60      3,494,015.60           │
└─────────────────────────────────────────────────────────────────────────┘
```

### 5.4 Employee self-service (mobile first)

Portal shell: no sidebar. A 56px top bar shows the company mark and avatar. On < 768px, a **bottom nav** (glass, 64px plus safe-area inset) has Home, Attendance, Payslips, Leave, and Me. On ≥ 768px, the same items move to a top tab bar and the content is centered at a 720px max width.

```
┌──────────────────────────┐
│ ◆ Careview         (AV)  │
│ Good morning, Andrea     │
│ ┌──────────────────────┐ │
│ │ Latest pay  Nov 30   │ │  ← indigo hero, glass inner card
│ │ ₱14,752.52           │ │
│ │ Net pay, Nov 16–30   │ │
│ │ [View payslip]       │ │
│ └──────────────────────┘ │
│ Today  In 8:02 AM  Out — │
│ Leave  VL 7.5  SL 5.0    │
│ This cutoff: 11 days ✓   │
│  1 late (45 min) ⚠       │
├──────────────────────────┤
│ ⌂   🕑   ₱   🌴   ☺      │  ← bottom nav
└──────────────────────────┘
```

Touch targets are ≥ 44×44px. Payslip download opens the server-generated PDF in a new tab. Net pay is visible by default, with an "eye" toggle that hides amounts for privacy on shared screens (the setting is remembered).

### 5.5 Employee directory + profile drawer

```
┌ Employees  [+ Add employee]  [Import]──────────────────────────────────┐
│ FilterBar: [Search name / emp no.] [Branch ▾] [Dept ▾] [Status ▾]       │
│ Emp no.  Name                 Position        Branch  Status    Hired   │
│ 0007     Andrea Villanueva    Care Coord.     Makati  Regular   2021-03 │◀ click
└─────────────────────────────────────────────────────────────────┬───────┘
                                    Drawer (Sheet, 640px)  ────────┘
┌ (AV) Andrea Villanueva  0007   [Regular]   [Edit] [⋯]         ✕ ┐
│ Care Coordinator, Makati HQ, reports to M. Tan                  │
│ [Overview][Employment][Compensation][Gov't IDs][Documents][History]
│ Gov't IDs:                                                       │
│  SSS        •• ••••••• 4821   [Reveal]  (HR only, reason + audit) │
│  PhilHealth •••• •••• 3307                                       │
│  Pag-IBIG   •••• •••• 9150                                       │
│  TIN        •••-•••-•••-000                                      │
│ History: ● 2024-01 Salary adj. ₱28,000 → ₱32,000 (by M. Tan)     │
│          ● 2021-09 Regularized                                   │
└──────────────────────────────────────────────────────────────────┘
```

- The drawer keeps the table visible (on ≥ 1280px). Below that, the drawer is full-screen. Deep link: `/employees/0007?tab=compensation`.
- The Compensation tab is visible to HR and Payroll only. The rate history shows effective dates.
- History is a vertical timeline with typed events (hire, regularization, transfer, salary change, separation). Each event shows the actor and timestamp.

### 5.6 DTR import wizard

A 6-step horizontal stepper. Steps are a real sequence, so they are numbered. Users can go back without losing state. Validation runs server-side and the UI polls.

```
 (1) Upload ─ (2) Map columns ─ (3) Validate ─ (4) Review ─ (5) Confirm ─ (6) Results
┌ Validate: biometrics_cebu_nov16-30.csv  (616 rows, 44 employees) ───────┐
│ ✓ 598 valid     ⚠ 12 warnings     ✕ 6 errors (must fix or exclude)       │
│ [Errors 6] [Warnings 12] [All rows]                     [Download report]│
│ Row  Emp no.  Date     In     Out    Issue                         Action│
│ 37   0099     Nov 18   08:00  17:04  Unknown employee number      [Excl.]│
│ 214  0031     Nov 21   08:02  07:55  Time-out earlier than time-in [Fix] │
│ 402  0012     Nov 30   08:10  19:30  Worked on regular holiday     ⚠ ok  │
│                                    [Back]  [Exclude 6 and continue]      │
└──────────────────────────────────────────────────────────────────────────┘
```

- **Map columns:** source column on the left, target field on the right (Combobox), plus a sample of 3 values. The mapping is auto-detected from the header and saved as a template per device/branch.
- **Review discrepancies:** this compares imported punches with the schedule (late, undertime, OT, absences, rest-day work) and with any existing records for the same dates (duplicate import guard). Each discrepancy can be accepted, overridden with a reason, or flagged for HR.
- **Confirm:** a summary sentence plus a checkbox: "I reviewed 12 warnings."
- **Results:** counts plus a link to the attendance period. The import is versioned (`A-1182`) so payroll lines can cite it.

### 5.7 Payroll processing workspace

Stepper: **Select period → Review employees → Validate attendance → Compute → Review → Submit → Release.** The stepper reflects the run status. Steps after Submit are locked for the preparer until HR approves.

```
┌ PR-2026-11B  Nov 16–30, 2026 (semi-monthly)  [Computed]  Prepared by J. Castillo ┐
│ ✓Period ✓Employees ✓Attendance ✓Compute ▸Review ○Submit ○Release                 │
├──────────────────────────────────────────────────────────────────────────────────┤
│ Totals: 148 emp  Gross ₱3,184,620.40  Deductions ₱612,388.15  Net ₱2,572,232.25  │
│ FilterBar  [Search] [Branch ▾] [Has warning ▾]                 [Recompute] [⋯]   │
│ ▾ 0007 Andrea Villanueva  Makati   18,314.97   3,562.45   14,752.52   ⚠1         │
│   ┃ Earnings                                                                     │
│   ●─ Basic pay      Compensation rec. #C-0007-3   ₱32,000/mo ÷ 2     16,000.00   │
│   ●─ Overtime       DTR A-1179 rows 12,19         229.89/h × 6.00h    1,379.34   │
│   ●─ Night diff.    DTR A-1179 row 19             18.39/h × 4.00h        73.56   │
│   ●─ Rice allow.    Benefit setup (de minimis)    fixed               1,000.00   │
│   ●─ Late/undert.   DTR A-1179 row 22             183.91/h × 0.75h     −137.93   │
│   ◆  Gross pay                                                       18,314.97   │
│   ┃ Deductions                                                                   │
│   ●─ SSS (EE)       SSS table v2026.1*            bracket             800.00     │
│   ...                                                                            │
│   ◆  Net pay        18,314.97 − 3,562.45                             14,752.52   │
│ ▸ 0012 Marco Dizon        Cebu    21,450.00   3,987.20   17,462.80               │
└──────────────────────────────────────────────────────────────────────────────────┘
 * Sample data — statutory settings not validated
```

- Breakdown columns: **Item, Source (linked), Rate, Qty, Formula, Result.** Formula is shown in plain math (`₱32,000.00 × 12 ÷ 261 ÷ 8 = ₱183.91/h`), and hovering a rate shows its derivation.
- Rows with warnings sort first by default. The warning chip opens a popover with the specific issue.
- **Compute** is long-running. The UI shows a determinate progress bar (`92 / 148`) and stays navigable. On completion, a toast says "Computed 148 employees."
- **Submit** opens `ConfirmImpactDialog`. After submit, the run is read-only for the preparer and shows "Waiting for HR approval."

### 5.8 Payroll approval interface

```
┌ Approve payroll PR-2026-11B  [Pending approval] ─────────────────────────┐
│ MakerChecker: Prepared by Jun Castillo (Payroll) · You: Maricel Tan (HR) ✓│
├──────────────┬──────────────┬──────────────┬─────────────────────────────┤
│ Net pay      │ Gross        │ Deductions   │ Variance vs PR-2026-11A     │
│ 2,572,232.25 │ 3,184,620.40 │ 612,388.15   │ +73,821.35 (+2.95%)         │
├──────────────┴──────────────┴──────────────┴─────────────────────────────┤
│ Warnings (4)                          │ Biggest movers vs last period     │
│ ⚠ 4 employees OT > 20h                │ 0023 R. Ocampo   +4,210.00 OT     │
│ ⚠ 1 new hire, prorated (0151)         │ 0151 new hire    +9,880.00        │
│ ⚠ 2 negative-net checks passed at 0   │ 0044 J. Reyes    −1,250.00 loan   │
│ ⓘ Cebu DTR had 6 excluded rows        │                                   │
├───────────────────────────────────────┴───────────────────────────────────┤
│ Employee register (DataTable, read-only, breakdown expandable)            │
└───────────────────────────────────────────────────────────────────────────┘
╔ glass sticky bar ════════════════════════════════════════════════════════╗
║ [Return for correction]                         [Approve payroll ₱2.57M] ║
╚══════════════════════════════════════════════════════════════════════════╝
```

- **Preparer ≠ approver:** when the signed-in user prepared the run, the Approve button is disabled and the bar shows "You prepared this run. Another HR / Super Admin must approve it." The server enforces this too; the UI only explains it.
- **Return for correction** opens a dialog with a required reason (min 10 chars), optional affected employees (multi-select), and the confirm button "Return to preparer". The reason appears on the run timeline and in the preparer's notification.
- **Approve** opens `ConfirmImpactDialog`. It must name the exact net total and employee count.
- The variance tile shows the absolute and percentage change. A variance above a configurable threshold (default ±10%) adds a warning automatically.

### 5.9 Payslip (A4, generated by PDFKit)

> **Update 2026-12-07:** the PDF payslip will follow Careview's **existing payslip form** (see [14-current-payslip-analysis.md](14-current-payslip-analysis.md)) so employees and auditors get a familiar document:
>
> ```
> [logo] CAREVIEW CORPORATION                                         PAYSLIP
>        <company address>
> EMPLOYEE NO. │ <no>               │ PAYROLL PERIOD │ <start – end>
> NAME         │ <LAST, FIRST M.>   │ DEPT. / CTR.   │ <cost center>
> DESIGNATION  │ <position>         │ WORKING DAYS   │ <n> DAYS
> ─────────────────────────────────────┬──────────────────────────────────
> GROSS TAXABLE PAY     %    #   AMOUNT│ DEDUCTIONS            #   AMOUNT
> Basic pay / allowances / hazard / retro│ Absences, Tardiness/Undertime
> OVERTIME: 13 premium rows w/ multiplier│ WITHHOLDING TAX: Salary, Incentives
> ALLOWANCES / INCENTIVES               │ SSS · PhilHealth · Pag-IBIG
> TOTAL GROSS TAXABLE PAY               │ SSS LOAN · HDMF LOAN · ADVANCES
> Non-taxable: Bonus, 13th month, Leave conversion, Subsidy, Honorarium, Meal
> TOTAL GROSS PAY                       │ TOTAL DEDUCTIONS
> SUMMARY: Gross pay · Deductions · NET PAY (largest figure)
> Acknowledgement text + employee signature │ Certified correct by: <HR certifier>
> <form control code · revision · effective date>
> ```
>
> Rows are driven by the configured earning/deduction types (fixed order, zero rows shown as "-" like the current form), so adding a new allowance never needs a template change. The certifier name/title, acknowledgement text and form control code are settings. The modern layout below stays as the **web/mobile `PayslipView`** in the employee portal, generated from the same snapshot.

The web `PayslipView` and the PDF share one data spec (A4 = 595 × 842pt, 36pt margins); the visual below is the portal view.

```
┌──────────────────────────────────────────────────────────────┐
│ ◆ Bayanihan Care Services, Inc.          PAYSLIP (title case: │
│   Makati HQ, 12F Fictional Tower...       "Payslip")          │
│                                          Nov 16–30, 2026      │
│                                          Pay date Nov 30, 2026│
├──────────────────────────────────────────────────────────────┤
│ Andrea Villanueva    Emp no. 0007   Care Coordinator, Makati  │
│ TIN •••-•••-•••-000   SSS ••-•••••••-4821   Monthly ₱32,000.00│
├────────────────────────────┬─────────────────────────────────┤
│ Earnings          Amount   │ Deductions             Amount   │
│ Basic pay      16,000.00   │ SSS (EE)               800.00   │
│ Overtime 6.00h  1,379.34   │ PhilHealth (EE)        400.00   │
│ Night diff 4h      73.56   │ Pag-IBIG (EE)          100.00   │
│ Rice allowance  1,000.00   │ Withholding tax      1,012.45   │
│ Late 0.75h      −137.93    │ SSS salary loan      1,250.00   │
│ Gross pay      18,314.97   │ Total deductions     3,562.45   │
├────────────────────────────┴─────────────────────────────────┤
│                                  Net pay   ₱14,752.52         │
│ Year to date: Gross ₱401,927.30  Tax ₱22,274.10  Net ₱322,510.84│
│ Leave balance: VL 7.5  SL 5.0                                │
│ Run PR-2026-11B, approved Nov 28, 2026, ref. 7F3A-0007        │
│ System-generated payslip. Questions: payroll@bayanihan.example│
└──────────────────────────────────────────────────────────────┘
```

**Shown:** company name/branch, period, pay date, employee name/number/position, monthly rate, itemized earnings (with qty), itemized deductions, gross, total deductions, net (largest element), YTD summary, leave balances, run reference, generation timestamp.
**Omitted or masked:** full government ID numbers (last 4 only), bank account (last 4 only), employer contributions (they are not employee deductions; they are available in reports), approver identity (only "approved" plus date), internal remarks and warning flags, other employees' data, and the exact statutory table version (this goes in the audit trail instead).
Print rules: black-and-white safe, no background fills except a 4% grey band behind the Net pay row, Geist Mono embedded for figures, and a fallback to Courier only if the font fails to embed (logged as an error).

---

## 6. Responsive behavior

| Breakpoint | Back office | Employee portal |
|---|---|---|
| `< 640` (sm) | Read-only views. Dashboards stack in 1 column, tables become card lists (key fields + net). Payroll workspace shows "Open on a larger screen to process payroll." Approval is allowed (stacked layout; sticky bar has 2 full-width buttons). | Primary design target. Bottom nav, single column, 16px gutters. |
| `640–767` | Same as above, 2-column tiles | Bottom nav, cards in 1 column with wider gutters |
| `768–1023` (md) | Sidebar starts icon-only, bento 6-col, tables scroll horizontally with pinned first column | Top tabs, centered 720px |
| `1024–1279` (lg) | Sidebar expandable (overlay), profile drawer full-height overlay | — |
| `≥ 1280` (xl) | Sidebar expanded by default, drawer pushes content, bento 12-col | — |
| `≥ 1536` (2xl) | Content max-width 1600px, payroll table shows all columns, including Formula | — |

Tables never truncate money. Text columns truncate with a tooltip, and money columns stay at full width. The column-visibility menu hides less important columns first (per-column `priority`).

---

## 7. Animation strategy (Motion)

**Principle:** motion answers a user action or signals a change of state. There is one orchestrated moment per screen at most.

| What animates | How | Duration / easing |
|---|---|---|
| Drawer, Sheet, Dialog open/close | Slide 16px + fade; scrim fade | 220ms in / 160ms out, `cubic-bezier(.2,.8,.2,1)` |
| Calculation breakdown expand | Height auto + the rail draws top to bottom (stroke-dashoffset) | 240ms, then rail 320ms `easeOut` |
| Stepper advance | Active pill slides to the next step (`layoutId`) | 260ms spring (stiffness 380, damping 32) |
| Status change (e.g. Computed → Pending approval) | Badge cross-fades; the timeline node fills | 200ms |
| Toasts | Slide up 8px + fade | 200ms |
| Bento dashboard first load | Single stagger of tiles, 30ms apart, opacity + 6px | 180ms each, once per session |
| Sidebar collapse | Width tween; labels fade at 50% | 200ms |
| Compute progress | Determinate bar fill | Linear, tied to real progress |

**Never animates:** money values (no count-up tickers on financial figures, because a moving number cannot be read or trusted), table rows on sort/filter (instant re-render), payslip content, journal entries, DTR validation results, or anything ambient/looping besides a real "Computing" spinner.

**`prefers-reduced-motion: reduce`:** Motion's `MotionConfig reducedMotion="user"` turns transforms off. Drawers and dialogs fade only (120ms). The rail appears without drawing. The bento stagger is removed. The spinner is replaced by a static icon plus a "Computing… 92 of 148" text update. The CSS global rule sets `animation-duration: .01ms` and `transition-duration: .01ms` as a backstop.

---

## 8. Accessibility checklist (WCAG 2.2 AA)

- [ ] Text contrast ≥ 4.5:1 (≥ 3:1 for ≥ 18.66px bold / 24px). Status text uses the darker steps in §2.2. Verify both themes with axe in CI.
- [ ] Non-text contrast ≥ 3:1 for input borders, focus rings, chart marks, and badge borders.
- [ ] Focus ring: 2px `--primary` plus a 2px offset in `--surface` color, visible on every interactive element, never removed. In dark mode, the ring is `#A5B4FC`.
- [ ] Status is never color-only: icon + text label on every badge, and a minus sign on negative money.
- [ ] Full keyboard paths: sidebar, command palette, DataTable (arrow-key cell navigation via roving tabindex, Enter to expand breakdown, Space to select), stepper, wizard, drawer (focus trap, Esc closes, focus returns to the trigger).
- [ ] Skip link "Skip to main content" as the first focusable element.
- [ ] Landmarks: `nav` (sidebar, labelled "Main"), `header`, `main`, `aside` (drawer). One `h1` per page.
- [ ] Tables: real `<table>` with `<th scope>`, `aria-sort` on sortable headers, totals in `<tfoot>`, expandable rows with `aria-expanded` + `aria-controls`.
- [ ] Money read correctly: `aria-label="minus 137 pesos and 93 centavos"` is unnecessary; instead, use the text "−₱137.93" with the U+2212 minus plus a visually hidden "minus" prefix for screen readers.
- [ ] Live regions: compute progress and import validation counts in `aria-live="polite"`; errors on submit in `role="alert"`.
- [ ] Forms: visible labels (never placeholder-only), errors tied with `aria-describedby`, required marked in text, Return reason textarea announces its character requirement.
- [ ] Masked IDs: the Reveal button labelled "Reveal SSS number (logged)". The masked value is read as "ending in 4821".
- [ ] Target size ≥ 24×24 (back office) and ≥ 44×44 (portal).
- [ ] Charts: each has a title, a text summary, and a "View as table" toggle. Single-series charts need no legend. Tooltips are reachable by keyboard focus on marks.
- [ ] Respect `prefers-reduced-motion`, `prefers-reduced-transparency`, `prefers-color-scheme` (System default), and `forced-colors` (badges get borders, glass becomes solid).
- [ ] Zoom to 200% and reflow at 320px CSS width without loss (portal); back office reflows to card lists.
- [ ] Language `lang="en-PH"`; dates and numbers via `Intl` with `en-PH` locale and `Asia/Manila` timezone.
- [ ] Session timeout warning 2 minutes before expiry with "Stay signed in" (WCAG 2.2.1).

---

## 9. Implementation notes for Phase 2

- Tokens live in `src/styles/tokens.css` (`:root` and `.dark`), and the Tailwind config maps them in. shadcn components are copied in and restyled only through tokens, with no hard-coded hex in components.
- Fonts are self-hosted via `@fontsource-variable/plus-jakarta-sans`, `@fontsource-variable/inter`, and `geist` (OFL), with no Google Fonts call in production (privacy + offline LAN deployments). The prototype uses the Google Fonts CDN for convenience only.
- Money is handled as decimal strings end-to-end in the UI. Formatting lives in one `formatPeso()` util. Sums shown in the UI come from the API, never from client-side addition.
- Recharts: single-hue indigo series by default. Status colors are reserved for status. Charts with ≥ 2 series use a validated categorical palette (validate before Phase 2 build).
- Open questions are listed in the hand-off notes of this deliverable (payslip branding assets, OT display rounding, whether Payroll Officer may see Government IDs masked or not at all).
