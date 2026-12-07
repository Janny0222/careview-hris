# L. Company Policy Questionnaire — Careview HRIS

> Phase 1 deliverable · **To be answered by HR, Payroll and Bookkeeping before Phase 6 (payroll engine) starts.** Sections 1–4 are needed earlier (Phase 3–4).
>
> Each item is tagged:
> - **[LAW]** — legally mandated; the system will enforce the statutory minimum. We only need to confirm how the company applies it (and whether it gives *more* than the law).
> - **[POLICY]** — company choice; the system cannot be built correctly without your answer.
>
> Please attach samples wherever asked — real files are best, **with names and IDs blanked out**.

## 0. Already learned from the current payslip (doc 14) — please confirm

- Semi-monthly payroll; cutoff example Nov 16–30 (answers part of 7.1–7.2; pay dates still needed).
- 5-day week, with regular holidays counted as working days → likely **factor 261** (7.5 still needs explicit confirmation).
- Contributions split 50/50 per cutoff: SSS on projected monthly taxable compensation, PhilHealth on monthly basic (partly answers 9.1–9.2).
- 13th month paid inside the regular Nov 16–30 run (partly answers 8.7).
- **New questions Q1–Q8 in [doc 14 §6](14-current-payslip-analysis.md#6-new-questions-for-hr--payroll)**: the ₱3,000 tax exclusion, the 13th-month computation, Dept./Ctr. meaning, employee-number format, holiday multipliers for monthly-paid staff, "Special Holiday Rate 4.00", incentive tax, and the signature block.

## 1. Company & organization
| # | Question | Tag |
|---|---|---|
| 1.1 | Registered legal name, trade name, address, TIN, RDO code, SSS/PhilHealth/Pag-IBIG employer numbers | [LAW] |
| 1.2 | How many branches? Which **region** is each in (for minimum wage and local holidays)? | [LAW] |
| 1.3 | List of departments, positions, cost centers. Do cost centers = departments, or different? | [POLICY] |
| 1.4 | Approximate headcount now and in 3 years | [POLICY] |
| 1.5 | Is there a union / CBA? (CBA terms override some defaults) | [LAW] |
| 1.6 | Is there more than one legal entity that pays employees? | [POLICY] |

## 2. Employees & classifications
| # | Question | Tag |
|---|---|---|
| 2.1 | Employment types used (Regular, Probationary, Contractual, Project-based, Part-time, Seasonal, Consultant…)? Are consultants/contractors paid through payroll? | [POLICY] |
| 2.2 | Employee number format — length, prefix, leading zeros? Will existing numbers be kept? | [POLICY] |
| 2.3 | Who are **Minimum Wage Earners** (tax-exempt treatment)? | [LAW] |
| 2.4 | Are there managerial/supervisory staff **exempt from OT/holiday premiums** (Labor Code Art. 82 managerial employees, field personnel)? Who? | [LAW] |
| 2.5 | Probationary period length; regularization reminder lead time | [LAW]/[POLICY] |
| 2.6 | Which personal fields does HR actually need (sex, civil status, dependents, blood type…)? We will collect nothing extra. | [POLICY] |
| 2.7 | Where are current 201 files (paper, Excel, Drive)? Please share the masterlist columns. | — |

## 3. Work schedules & attendance
| # | Question | Tag |
|---|---|---|
| 3.1 | Standard workweek: 5 or 6 days? Which days are rest days? Any compressed workweek arrangements? | [POLICY] |
| 3.2 | List all shifts (start, end, break length, paid/unpaid break). Any night shifts, rotating shifts, flexi-time, split shifts? | [POLICY] |
| 3.3 | Grace period for lates (minutes)? Is lateness beyond grace deducted from minute 1 or only beyond grace? | [POLICY] |
| 3.4 | Late/undertime rounding (exact minutes, per 15 min, per 30 min)? | [POLICY] |
| 3.5 | How should a **missing time-out** be handled — pending review always (recommended), or a default rule? | [POLICY] |
| 3.6 | Break policy: is the meal break logged in the biometric? Unpaid 60 min? | [POLICY] |
| 3.7 | **Biometric device brand/model**; please export a sample log file (Excel/CSV) for one week. Does the device use the same employee numbers as HR? | — |
| 3.8 | How are official business, field work, remote work recorded today? | [POLICY] |
| 3.9 | Who approves attendance corrections — HR only, or supervisor first? | [POLICY] |

## 4. Overtime & premiums
| # | Question | Tag |
|---|---|---|
| 4.1 | Is OT pre-approval required? Who approves? | [POLICY] |
| 4.2 | Minimum OT block (e.g. 30 min) and rounding | [POLICY] |
| 4.3 | Overtime premium rates — statutory (125% / 169% / 260%…) or **higher** by company policy/CBA? | [LAW] min / [POLICY] above |
| 4.4 | Night differential — statutory 10% (22:00–06:00) or higher? | [LAW] min / [POLICY] above |
| 4.5 | Is undertime ever offset by overtime? (Generally not allowed on different days.) | [LAW] |

## 5. Holidays
| # | Question | Tag |
|---|---|---|
| 5.1 | Do you follow the national proclamation each year? Any **company holidays** (e.g. anniversary)? | [LAW]/[POLICY] |
| 5.2 | Local holidays per branch (city charter days)? | [LAW] |
| 5.3 | Are **monthly-paid** employees deducted for unworked **special non-working days**? (Most companies: no.) | [POLICY] |
| 5.4 | Holiday pay for daily-paid when absent the day before — follow DOLE rule strictly? | [LAW] |

## 6. Leave
| # | Question | Tag |
|---|---|---|
| 6.1 | Leave types offered beyond statutory (VL, SL, emergency, birthday, bereavement…)? Days per year each? | [POLICY] |
| 6.2 | Statutory leaves to configure: Service Incentive Leave (5 days after 1 year), Maternity (105 days), Paternity (7 days), Solo Parent (7 days), VAWC (10 days), Special Leave for Women (up to 2 months) — durations to be re-verified against current law before configuration. Any company enhancements? | [LAW] |
| 6.3 | Accrual: upfront on Jan 1, monthly accrual, or on anniversary? Pro-rated for new hires? | [POLICY] |
| 6.4 | Carryover and expiry rules; are unused leaves converted to cash (SIL must be convertible)? When? | [LAW]/[POLICY] |
| 6.5 | Half-day / hourly leave allowed? | [POLICY] |
| 6.6 | Current leave balances per employee (for opening ledger entries) | — |
| 6.7 | Who approves leave? Any blackout dates? | [POLICY] |

## 7. Payroll calendar & computation
| # | Question | Tag |
|---|---|---|
| 7.1 | Payroll frequency per employee group (semi-monthly, monthly, weekly)? | [POLICY] |
| 7.2 | **Attendance cutoff dates** (e.g. 26th–10th and 11th–25th) vs **pay dates** (e.g. 15th and 30th)? | [POLICY] |
| 7.3 | If a pay date falls on a weekend/holiday — pay earlier or later? | [POLICY] |
| 7.4 | Salary types used: monthly, daily, hourly? Who is on which? | [POLICY] |
| 7.5 | **Daily rate factor** for monthly-paid: 261, 313, 365, or other? How was it determined? | [POLICY] — critical |
| 7.6 | Hours per day for hourly rate (8?) | [POLICY] |
| 7.7 | Mid-cutoff hire/raise/separation: pro-rate by working days, calendar days, or daily-rate method? | [POLICY] |
| 7.8 | Rounding rules currently used (per line to centavo? nearest peso on net?) | [POLICY] |
| 7.9 | Is there a **minimum net pay** rule (e.g. never below ₱0 or below X% of gross)? | [POLICY] |
| 7.10 | Please share **your current payroll Excel file** for 2 recent cutoffs (anonymized) — it becomes our validation baseline. | — |

## 8. Allowances, benefits & deductions
| # | Question | Tag |
|---|---|---|
| 8.1 | List all allowances (rice, meal, transport, communication, clothing, etc.): amount, frequency, who gets it, taxable or de minimis? | [LAW] (tax treatment) / [POLICY] |
| 8.2 | Are allowances affected by absences (pro-rated)? | [POLICY] |
| 8.3 | Incentives, commissions, bonuses — how computed, when paid, included in 13th month? | [POLICY] |
| 8.4 | Other deductions (uniform, cash shortages, cooperative, HMO share…) — each needs written employee authorization | [LAW] |
| 8.5 | Company loans & salary advances: interest? max amount? amortization rules? | [POLICY] |
| 8.6 | SSS and Pag-IBIG loans currently being deducted — list with amortization amounts | — |
| 8.7 | Is 13th-month pay paid once (December) or split (e.g. half in May/June)? Does the company include anything beyond basic salary? | [LAW] min / [POLICY] |
| 8.8 | Other year-end/mid-year bonuses? | [POLICY] |

## 9. Government contributions & tax
| # | Question | Tag |
|---|---|---|
| 9.1 | Contribution deduction schedule: **A** all on 2nd cutoff, **B** 50/50 with true-up (recommended), or **C** 50/50 on monthly rate? | [POLICY] |
| 9.2 | SSS compensation base used today: basic only or total compensation? (Law: actual compensation.) | [LAW] |
| 9.3 | Does the company pay Pag-IBIG **above** the mandatory ₱200 for employees who request it? | [POLICY] |
| 9.4 | Does the company shoulder any employee share (e.g. pays employee's PhilHealth)? (Then it becomes taxable compensation.) | [POLICY] |
| 9.5 | Year-end tax annualization: done in December's last payroll today? Refunds paid how? | [LAW] |
| 9.6 | New hires with **previous employers this year** — do you collect their BIR 2316? | [LAW] |
| 9.7 | Who prepares BIR 1601-C, 2316, alphalist, SSS/PhilHealth/Pag-IBIG remittance files today? Which formats do you need the system to produce? | [LAW] |

## 10. Approvals & controls
| # | Question | Tag |
|---|---|---|
| 10.1 | Who prepares payroll? Who approves? (Must be different people.) Who is the backup approver? | [POLICY] |
| 10.2 | Threshold for "sensitive" manual adjustments needing HR approval (e.g. any amount > ₱1,000, any statutory line) | [POLICY] |
| 10.3 | Who may see salaries? (HR head only? all HR staff? Payroll?) | [POLICY] |
| 10.4 | When are payslips released to employees — on approval, on pay date, a fixed time? | [POLICY] |
| 10.5 | Who are the ≥ 2 Super Admins? | [POLICY] |

## 11. Bookkeeping & disbursement
| # | Question | Tag |
|---|---|---|
| 11.1 | Accounting system used (QuickBooks, Xero, SAP B1, Excel, other)? Export/import format it accepts? | — |
| 11.2 | Chart of accounts codes for: salaries expense (by department?), OT, allowances, employer contributions, SSS/PhilHealth/Pag-IBIG payable, withholding tax payable, loans receivable, payroll payable, cash/bank | [POLICY] |
| 11.3 | Is payroll cost allocated by department, branch, cost center, or project? | [POLICY] |
| 11.4 | How is salary paid: payroll bank (which bank?), cash card, cash, check, e-wallet? | [POLICY] |
| 11.5 | Please share the bank's **payroll upload file specification** (if bank transfer) | — |
| 11.6 | Who records disbursements and remittances; how is reconciliation done today? | [POLICY] |

## 12. Data, privacy & operations
| # | Question | Tag |
|---|---|---|
| 12.1 | Who is the company's Data Protection Officer? Is the company NPC-registered? | [LAW] |
| 12.2 | Record retention preference (proposal: 10 years for payroll/time records) | [LAW] min / [POLICY] |
| 12.3 | Internal server or cloud? Is there IT staff to maintain a server? | [POLICY] |
| 12.4 | Will employees access self-service from personal phones outside the office? | [POLICY] |
| 12.5 | Target go-live date and which cutoff to run in parallel first | [POLICY] |
| 12.6 | Who will sign off validation: HR, Payroll, Bookkeeping representatives (names) | [POLICY] |
