# G. Payroll Calculation Strategy — Careview HRIS

> Phase 1 deliverable · Status: **DRAFT — awaiting approval and validation by your payroll professional / accountant**
>
> ⚠️ Everything marked **[POLICY]** is a company choice that HR must confirm. Everything marked **[STATUTORY]** was checked against the sources in §14 as of 2026-12-07 and must be re-verified against the official issuance (PDF) before activation. All names and amounts in the examples are fictional.

## 1. Principles

1. **The engine is a pure function** of (inputs, rules) → itemized lines. No hidden state, no current-date lookups.
2. **Every line carries its formula.** E.g. `LATE: 45 min × ₱172.413793/60 = ₱129.31 (policy v1, attendance record 2027-01-12)`.
3. **Decimal.js everywhere; round once per line** to centavos (`ROUND_HALF_UP` unless policy says otherwise). Totals are sums of rounded lines → payslips always foot.
4. **Rules are data, effective-dated and versioned:** policy (divisors, rounding, schedules), premium multipliers, SSS/PhilHealth/Pag-IBIG tables, BIR table.
5. **Monthly obligations are tracked per month, not per cutoff,** so splitting across cutoffs can never double-deduct.
6. **Employer contributions are separate line kind** (`EMPLOYER_CONTRIBUTION`) — they appear in cost reports and journal entries, never in net-pay math.

## 2. Pipeline (per employee per run)

| # | Step | Output lines |
|---|---|---|
| 1 | Eligibility (employment dates, status, payroll group) | — |
| 2 | Resolve salary segments within the period (effective-dated) | `INFO.RATE` |
| 3 | Derive daily / hourly rates per segment | `INFO.DAILY_RATE`, `INFO.HOURLY_RATE` |
| 4 | Basic pay | `BASIC` |
| 5 | Attendance deductions (absence, unpaid leave, late, undertime) | `ABSENCE`, `LWOP`, `LATE`, `UNDERTIME` (negative earnings) |
| 6 | Premiums: OT, rest day, holiday, night differential | `OT_*`, `RD_*`, `HOL_*`, `ND_*` |
| 7 | Allowances & other earnings (recurring + one-time) | `ALW_*`, `BONUS`, `ADJ_*` |
| 8 | Gross pay | `GROSS` |
| 9 | Contribution bases (per agency definition) | `INFO.BASE_*` |
| 10 | Employee + employer contributions (month obligation × cutoff schedule) | `SSS_EE`, `PHIC_EE`, `HDMF_EE`, `SSS_ER`, `SSS_EC`, `PHIC_ER`, `HDMF_ER` |
| 11 | Taxable compensation (gross − non-taxable − EE mandatory contributions) | `INFO.TAXABLE` |
| 12 | Withholding tax (table for frequency; annualization in last run of year / final pay) | `WTAX` |
| 13 | Loans & other deductions in priority order, capped by balance and by min-net-pay rule | `LOAN_*`, `DED_*` |
| 14 | Net pay | `NET` |
| 15 | Validations → warnings | negative net, >X% variance vs last period, missing IDs, zero days, etc. |

## 3. Rates

### 3.1 Monthly-paid employees

Basic for a **semi-monthly** cutoff = **monthly rate ÷ 2** (no day counting) — the employee earns the same basic every cutoff, regardless of 15 vs 16 days. Absences/late are deducted from it using the derived daily/hourly rate.

**Daily rate** = (monthly rate × 12) ÷ **annual working-days factor** **[POLICY]**

| Factor | Typical use | Meaning |
|---|---|---|
| **261** | 5-day week (Mon–Fri), rest days Sat–Sun unpaid | Monthly salary covers working days + regular holidays |
| **313** | 6-day week, Sunday rest day | Same, 6 days |
| **365** | Paid every day incl. rest days and holidays | Common for "monthly-paid, paid for all days" |

> The factor must match how the salary was actually agreed (does the monthly salary already include pay for rest days and regular holidays?). Using a too-high factor undervalues the daily rate, which under-pays OT and holiday premiums — a compliance risk. **HR + accountant must choose and sign off.** The system stores it in `payroll_policies` (versioned) and every line shows which factor was used.

**Hourly rate** = daily rate ÷ hours per day (default 8) **[POLICY]**

### 3.2 Daily-paid employees
Paid for **days actually worked** + paid leaves + **unworked regular holidays** (if eligible — see §6) at the daily rate. Hourly = daily ÷ 8.

### 3.3 Hourly-paid employees
Paid for **approved hours worked**; hourly rate given. Premiums use the same multipliers on the hourly rate. Holiday pay entitlement for hourly/part-time staff is computed pro-rata to their normal hours **[POLICY + STATUTORY — confirm with accountant]**.

### 3.4 Minimum-wage check
Each segment's derived daily rate is compared with the configured regional minimum wage (by branch region, effective-dated wage orders) → warning if below. Employees flagged **Minimum Wage Earner (MWE)** get MWE tax treatment (§9).

## 4. Attendance deductions

| Item | Formula | Notes |
|---|---|---|
| Absence (unpaid, no approved leave) | days × daily rate | Only for days the attendance engine marked **absent** *and* a human did not mark them pending/excused. Missing logs are never auto-absences. |
| Leave without pay | days × daily rate | From approved LWOP |
| Late | late minutes (after grace, after rounding) × hourly ÷ 60 | Grace & rounding **[POLICY]**. Lates can't be "offset" by OT unless policy explicitly allows (Labor Code prohibits offsetting undertime by OT on another day). |
| Undertime | undertime minutes × hourly ÷ 60 | Same |
| Partial-day / half-day | hours not worked × hourly | |

For monthly-paid employees, these are shown as **negative earnings** under basic, so the payslip reads: Basic ₱15,000.00 · Absences (−₱1,379.31) …

## 5. Overtime, rest day, holiday & night differential [STATUTORY — Labor Code Arts. 87, 93, 94, 86; DOLE holiday advisories]

Multipliers apply to the **hourly rate** (or daily rate for the first 8 hours). Stored as data in `holiday_pay_rules` so a new DOLE advisory = new version, not new code.

| Day type | First 8 hrs (worked) | OT (per hour beyond 8) | Not worked |
|---|---|---|---|
| Ordinary day | 100% | **125%** | No pay (daily-paid) / deduct (monthly-paid) |
| Rest day | **130%** | 130% × 130% = **169%** | — |
| Special non-working day | **130%** | **169%** | No work, no pay (unless policy/CBA) |
| Special non-working day on rest day | **150%** | 150% × 130% = **195%** | — |
| Regular holiday | **200%** | 200% × 130% = **260%** | **100%** (if eligible) |
| Regular holiday on rest day | 200% × 130% = **260%** | 260% × 130% = **338%** | 100% |
| Double regular holiday | **300%** | 390% | 200% |
| Double regular holiday on rest day | **390%** | 507% | 200% |
| Special working day | 100% (ordinary) | 125% | ordinary rules |

**Night differential:** +10% of the hourly rate **applicable on that hour** for work between **22:00 and 06:00**. Example: ND hour on a regular holiday = hourly × 200% × 10% (premium) on top of the 200% pay. ND on OT hours = hourly × OT multiplier × 10%.

**Regular-holiday eligibility (unworked):** paid if the employee was present or on paid leave on the workday immediately before the holiday (DOLE rule; exceptions for rest days preceding). The engine evaluates this from attendance and shows the reason when pay is withheld — HR can override with a reason.

**OT payable only if approved** (or policy says auto-approve up to N minutes). Unapproved excess time shows as `OT_UNAPPROVED` warning with ₱0 until resolved.

## 6. Monthly-paid holiday handling

- With factor **261/313**: unworked regular holidays are already inside the monthly salary → no extra line, no deduction. Worked regular holiday adds the **premium portion only** (extra 100% of daily rate) because the base 100% is already paid.
- With factor **365**: same treatment for rest days.
- Special non-working day not worked, monthly-paid: salary is not reduced unless policy states "no work, no pay" applies to monthly-paid **[POLICY — most companies do not deduct]**.

## 7. Government contributions [STATUTORY]

### 7.1 Current rules (verify against official PDF before activation)

| Agency | Rule in force (2026) | Basis | Split |
|---|---|---|---|
| **SSS** (Circular 2024-006, eff. Jan 2025; unchanged for 2026) | **15%** of Monthly Salary Credit (MSC); MSC **₱5,000 – ₱35,000** in ₱500 steps; regular SS on MSC up to ₱20,000, **MPF (WISP)** on the portion ₱20,500–₱35,000 | Total monthly compensation → MSC bracket | **EE 5% · ER 10%** + ER **EC ₱10** (MSC < ₱15,000) or **₱30** (MSC ≥ ₱15,000) |
| **PhilHealth** (RA 11223 final step; PIA confirms 5% for 2026) | **5%** of monthly basic salary; floor **₱10,000**, ceiling **₱100,000** → premium ₱500–₱5,000/month | Monthly basic salary | **50/50** |
| **Pag-IBIG** (HDMF Circular 460, eff. Feb 2024) | EE **1%** if monthly comp ≤ ₱1,500, else **2%**; ER **2%**; max fund salary **₱10,000** → max ₱200 EE + ₱200 ER | Monthly compensation | as stated |

These are loaded as **table versions** (bracket rows for SSS, rate rows for PhilHealth/Pag-IBIG), each with `source_reference`, `valid_from`, uploader and a different activator. The engine never contains a peso amount from a contribution table.

### 7.2 Monthly obligation and cutoff schedule [POLICY]

Contributions are **monthly** obligations. The engine computes the month's obligation, then deducts according to the configured schedule:

| Option | How it works | Trade-off |
|---|---|---|
| **A. Full on 2nd cutoff, actual compensation** | 2nd cutoff computes on actual month total (1st + 2nd cutoff) | Most accurate for SSS (actual compensation); 2nd payslip carries all deductions |
| **B. 50/50 on projected basis, true-up on 2nd cutoff** | 1st cutoff deducts half of the projected obligation; 2nd deducts (actual obligation − already deducted) | Smoother net pay; still exact for the month |
| **C. 50/50 on monthly basic rate** | Each cutoff deducts half of the obligation based on monthly rate | Simple; ignores OT/variable pay in SSS base → may under-remit for employees with variable pay |

**Current Careview practice (from the sample payslip, see doc 14):** **C′**, a 50/50 split each cutoff, with **SSS** computed on *projected monthly taxable compensation* (cutoff basic + allowance + hazard × 2) and **PhilHealth** on monthly basic. The engine will support C′ exactly, so the parallel run can match today's payroll.

**Recommendation: B** — smooth payslips *and* exact monthly totals. B catches what C′ misses: OT, incentives or an absence in one cutoff change the month's real SSS compensation. Double deduction is impossible because the engine reads `already_deducted_this_month` from approved runs of the same month (per agency) and only deducts the remainder; a resigned employee's final pay settles the month.

## 8. Taxable compensation

Taxable compensation = gross compensation − non-taxable items − employee mandatory contributions (SSS incl. MPF EE share, PhilHealth EE, Pag-IBIG EE up to the mandatory amount).

Non-taxable items (each earning type carries the flag):
- De minimis benefits **within the ceilings of RR 29-2025** (raised ceilings effective 2026 — load the exact amounts from the RR after verification); excess goes to "other benefits".
- 13th-month pay and other benefits **up to ₱90,000 per year** combined (TRAIN; unchanged for 2026 — bills to raise it to ₱150,000 are pending, not law). The engine tracks YTD and taxes the excess.
- MWE: statutory minimum wage, holiday pay, OT, ND and hazard pay are exempt.

## 9. Withholding tax [STATUTORY — RR 11-2018 Annex E, revised table effective 2023-01-01; still in force 2026]

Semi-monthly table (to be loaded as data; shown here for review):

| Taxable compensation (semi-monthly) | Withholding tax |
|---|---|
| ₱10,417 and below | ₱0.00 |
| Over ₱10,417 – ₱16,666 | 15% of excess over ₱10,417 |
| Over ₱16,667 – ₱33,332 | ₱937.50 + 20% of excess over ₱16,667 |
| Over ₱33,333 – ₱83,332 | ₱4,270.70 + 25% of excess over ₱33,333 |
| Over ₱83,333 – ₱333,332 | ₱16,770.70 + 30% of excess over ₱83,333 |
| Over ₱333,333 | ₱91,770.70 + 35% of excess over ₱333,333 |

Monthly, weekly and daily columns are loaded the same way. Annual graduated rates (₱0 up to ₱250,000; 15% / 20% / 25% / 30% / 35% brackets at ₱400k / ₱800k / ₱2M / ₱8M) are used for **annualization**.

**Year-end annualization (last regular run of December, or final pay on separation):** annual tax due on (YTD taxable compensation incl. this run) − YTD tax withheld → withhold the difference or refund the over-withholding. Includes taxable portion of 13th month/benefits above ₱90,000. Employees with previous employers in the same year need their **previous employer's BIR 2316** figures entered (YTD carry-in) **[STATUTORY]**.

## 10. 13th-month pay [STATUTORY — PD 851 and IRR]

13th month = **total basic salary actually earned in the calendar year ÷ 12**.

- "Basic salary" = basic pay net of absences/LWOP/late/undertime deductions. **Excludes** OT, ND, holiday premiums, allowances, and other items not part of basic — unless company policy or CBA includes them **[POLICY]**. Each earning type has `counts_toward_13th_month`.
- Rank-and-file employees who worked at least one month during the year are entitled; pro-rated naturally by the formula.
- Due **on or before December 24**; may be split (e.g. half in June) **[POLICY]** — engine subtracts amounts already paid.
- Careview currently pays it **inside the regular Nov 16–30 payroll** as a non-taxable line, so the engine supports 13th month as lines in a regular run as well as a standalone run. When it's paid before year-end, the basic for the rest of the year is projected, and a true-up happens in the last December run **[POLICY — confirm, doc 14 Q2]**.
- Separated employees get it pro-rated in final pay.
- Tax: exempt up to ₱90,000 combined with other benefits; excess is taxable compensation.

## 11. Salary changes, adjustments, retro pay

| Case | Treatment |
|---|---|
| Raise effective mid-cutoff | Period is split into salary segments; each segment's basic = (monthly ÷ 2) × segment working days ÷ cutoff working days **[POLICY — alternative: daily-rate method]**. Premiums use the rate of the day they occurred. |
| Mid-period hire / separation | Basic for monthly-paid = (monthly ÷ 2) × days employed (working days) ÷ cutoff working days **[POLICY]**; daily-paid simply has fewer days. |
| Retroactive raise (effective date in an already approved period) | New salary row with past `valid_from` is allowed; the engine computes the difference for each affected locked period and puts it in the **current** run as `ADJ_RETRO` lines referencing each original run. Original runs are never touched. |
| Manual adjustment | `payroll_adjustments` with reason; sensitive ones require HR approval before they can enter a submittable run. |
| Error found after approval, before release | HR returns run → reversal of that version → recompute (new version). |
| Error found after release/payment | Correction goes into the next run (or an off-cycle adjustment run). |

## 12. Loans & deductions order [POLICY]

Default priority: statutory contributions → withholding tax → SSS/Pag-IBIG loans (government) → company loans → salary advances → other authorized deductions. If net pay would fall below the configured minimum (e.g. ₱0 or a % of gross), lower-priority deductions are reduced/deferred and a warning is raised. A loan deduction never exceeds the outstanding balance. Loan ledger entries post **only when the run is approved**.

## 13. Worked examples (fictional — assumptions explicit)

> Assumptions used for all examples (**not** company policy until HR confirms): semi-monthly; factor **261** (5-day week); 8 hours/day; ROUND_HALF_UP per line; contribution option **C** in Example 1 for readability and option **A** in Example 2; statutory rules from §7 and §9. All people are fictional.

### Example 1 — Monthly-paid, regular cutoff

**Andrea Villanueva (#0007)** · monthly ₱30,000.00 · cutoff Jan 16–31, 2027 · 1 unpaid absence, 45 min late, 30 min undertime, 2 h approved ordinary-day OT, taxable communication allowance ₱500.00 per cutoff (assumed taxable).

| Line | Formula | Amount |
|---|---|---:|
| Daily rate | 30,000 × 12 ÷ 261 = 1,379.310345 | (info) |
| Hourly rate | 1,379.310345 ÷ 8 = 172.413793 | (info) |
| Basic | 30,000 ÷ 2 | 15,000.00 |
| Absence | 1 day × 1,379.310345 | −1,379.31 |
| Late | 45 min × 172.413793 ÷ 60 = 129.310345 | −129.31 |
| Undertime | 30 min × 172.413793 ÷ 60 = 86.206897 | −86.21 |
| OT (ordinary) | 2 h × 172.413793 × 1.25 = 431.034483 | 431.03 |
| Communication allowance | fixed | 500.00 |
| **Gross** | | **14,336.20** |
| SSS EE | MSC 30,000: 5% = 1,500.00 (SS 1,000 + MPF 500) ÷ 2 | −750.00 |
| PhilHealth EE | 30,000 × 5% = 1,500.00 ÷ 2 (EE half) = 750.00 ÷ 2 cutoffs | −375.00 |
| Pag-IBIG EE | min(30,000, 10,000) × 2% = 200.00 ÷ 2 | −100.00 |
| Taxable compensation | 14,336.20 − 1,225.00 | (13,111.20) |
| Withholding tax | (13,111.20 − 10,417) × 15% = 404.13 | −404.13 |
| **Net pay** | 14,336.20 − 1,225.00 − 404.13 | **12,707.07** |
| *Employer:* SSS ER + EC | (3,000 + 30) ÷ 2 | 1,515.00 |
| *Employer:* PhilHealth ER | 750 ÷ 2 | 375.00 |
| *Employer:* Pag-IBIG ER | 200 ÷ 2 | 100.00 |
| **Employer cost** | 14,336.20 + 1,990.00 | **16,326.20** |

### Example 2 — Daily-paid with holiday, rest day, OT, ND

**Marco Dizon (#0112)** · daily ₱800.00 (not MWE) · hourly ₱100.00 · cutoff second half of a month · 2nd cutoff, contribution option A (actual month compensation; 1st-cutoff gross was ₱11,200.00; month basic for PhilHealth = ₱20,000.00 assumed).

| Line | Formula | Amount |
|---|---|---:|
| Regular days | 11 days × 800 | 8,800.00 |
| Regular holiday worked | 8 h → 800 × 200% | 1,600.00 |
| Regular holiday unworked (eligible: present day before) | 800 × 100% | 800.00 |
| Rest day worked | 800 × 130% | 1,040.00 |
| Rest day OT | 2 h × 100 × 130% × 130% = 338.00 | 338.00 |
| Night differential (ordinary days) | 4 h × 100 × 10% | 40.00 |
| Late | 20 min × 100 ÷ 60 = 33.333333 | −33.33 |
| **Gross** | | **12,584.67** |
| SSS EE | month comp 11,200 + 12,584.67 = 23,784.67 → MSC 24,000 → 5% = 1,200.00 (SS 1,000 + MPF 200) | −1,200.00 |
| PhilHealth EE | 20,000 × 5% ÷ 2 | −500.00 |
| Pag-IBIG EE | 10,000 × 2% | −200.00 |
| Taxable | 12,584.67 − 1,900.00 | (10,684.67) |
| Withholding tax | (10,684.67 − 10,417) × 15% = 40.1505 | −40.15 |
| **Net pay** | | **10,644.52** |
| *Employer:* SSS ER 2,400 + EC 30 · PhilHealth 500 · Pag-IBIG 200 | | 3,130.00 |

### Example 3 — Hourly part-time

**Liza Ramos (#0215)** · ₱120.00/h · 48 approved hours · no premiums.
Basic = 48 × 120 = **₱5,760.00**. Taxable after contributions is below ₱10,417 → **₱0.00** tax. Contributions depend on the month total and the chosen option; SSS MSC floor ₱5,000 applies if month compensation is below ₱5,250.

### Example 4 — Mid-cutoff raise

**Andrea Villanueva (#0007)** · ₱30,000 → ₱33,000 effective **Sat, Jan 9, 2027** · cutoff Jan 1–15, 2027 has **11 working days** (Jan 1 [regular holiday, paid within salary], Jan 4–8, Jan 11–15).

| Segment | Formula | Amount |
|---|---|---:|
| Jan 1–8 (6 working days) | 15,000 × 6 ÷ 11 = 8,181.818… | 8,181.82 |
| Jan 9–15 (5 working days) | 16,500 × 5 ÷ 11 = 7,500.00 | 7,500.00 |
| **Basic** | | **15,681.82** |

Late/OT on Jan 12 use the new hourly rate (33,000 × 12 ÷ 261 ÷ 8 = 189.655172).

### Example 5 — 13th-month pay

**Joy Santos (#0301)** · hired **Mar 1, 2027** · monthly ₱30,000 · total unpaid absences in 2027: 2 days (2 × 1,379.310345 = 2,758.62).

| Item | Amount |
|---|---:|
| Basic earned Mar–Dec | 10 × 30,000 − 2,758.62 = 297,241.38 |
| 13th month | 297,241.38 ÷ 12 = 24,770.115 → **24,770.12** |
| Tax | ₱0 — within ₱90,000 exemption (assuming no other benefits) |

## 14. Statutory sources consulted (2026-12-07) — re-verify against official PDFs

- SSS contribution schedule 2025–2026 (15%, MSC ₱5,000–₱35,000, Circular 2024-006): [SSS](https://www.sss.gov.ph/) · [Grant Thornton](https://www.grantthornton.com.ph/insights/articles-and-updates1/tax-notes/sss-implements-revised-contribution-rates-for-2025/) · [Xero guide](https://www.xero.com/ph/guides/sss-contribution-table-2026/)
- PhilHealth 5% for 2026: [PIA](https://pia.gov.ph/news/philhealth-sets-5-premium-contribution-rate-for-2026/)
- Pag-IBIG ₱10,000 max fund salary (Circular 460): [DBM Circular Letter 2024-2](https://www.dbm.gov.ph/wp-content/uploads/Issuances/2024/Circular-Letter/CIRCULAR-LETTER-NO-2024-2-DATED-FEBRUARY-01-2024.pdf)
- BIR withholding table (RR 11-2018 Annex E, 2023 onward): verify on [bir.gov.ph](https://www.bir.gov.ph/) — secondary sources disagree on some base amounts; the table above is the commonly published version and must be checked against Annex E.
- 13th month ₱90,000 ceiling unchanged; de minimis ceilings raised by RR 29-2025: [KPMG flash alert 2026-014](https://kpmg.com/xx/en/our-insights/gms-flash-alert/2026/flash-alert-2026-014.html) · [Deloitte](https://www.deloitte.com/southeast-asia/en/services/tax/perspectives/dotd-hearts-changes.html)
- DOLE 2026 holiday pay advisories (e.g. LA 25 s.2026 for December): [Tribune](https://tribune.net.ph/2026/12/04/dole-reminds-employers-to-comply-with-december-holiday-pay-rules) · [GMA — 2027 holiday pay rules](https://www.gmanetwork.com/news/money/economy/1004230/dole-releases-2027-holiday-pay-rules/story/)

## 15. Validation before real payroll

1. Your payroll officer and accountant hand-compute ≥ 15 golden cases from real (anonymized) scenarios: monthly/daily/hourly, night shift, holidays, mid-cutoff hire/raise/resignation, loans, December annualization.
2. These become automated tests (`packages/payroll-engine/tests/golden`).
3. **Parallel run** ≥ 2 cutoffs: system vs current manual payroll; every peso of difference explained and signed off by HR, Payroll and Bookkeeping.
