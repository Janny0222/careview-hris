# Current Payslip Analysis — what the existing Careview payslip tells us

> Phase 1 addendum · 2026-12-07 · Source: one real payslip from the semi-monthly cutoff **Nov 16–30, 2026** (Careview Corporation payslip form, document control *KHC-CVC-ACC-F-002 Rev. 00*).
> **Privacy:** this document records the *structure and rules* only. The employee's name, number and pay amounts are intentionally left out, because these docs may live in a Git repository.

## 1. Facts confirmed by the payslip

| Topic | What the payslip shows | Design impact |
|---|---|---|
| Company | Careview Corporation, Makati City (NCR) | NCR wage orders and NCR/Makati local holidays apply to the head office |
| Frequency | Semi-monthly; period Nov 16–30 | Default payroll group = semi-monthly ✔ |
| Working days | "11 days" for Nov 16–30, 2026 = Mon–Fri only, **Nov 30 (Bonifacio Day) counted** | 5-day week; regular holidays count as paid working days → points to **factor 261** (still needs HR confirmation) |
| Employee number | 11-digit numeric string, apparently date-based + sequence | `employee_no` TEXT; validation pattern `^\d{11}$` (configurable); never numeric |
| Dept./Ctr. | A single field that combines department and cost center (holds a client/account-style name) | Payslip prints *cost center* (or department + cost center); see question Q3 |
| Basic pay | Monthly rate ÷ 2 | Confirms §3.1 of the payroll strategy |
| Taxable earnings on the form | Basic, Monthly Allowance, Hazard Pay, Retro Basic, Retro MA/HP, 13 OT/premium types, Pull-out / Supervisory / Relocation / Transportation allowances, Quarterly and Performance incentives | Seed list for `earning_deduction_types` (§4) |
| Non-taxable section | Bonus, **13th Month Pay**, Leave Conversion, Employee Subsidy Allowance, ISO Honorarium, Meal Benefit | Separate "non-taxable" block on the payslip; each has tax and 13th-month flags |
| 13th month | **Paid within the regular Nov 16–30 payroll**, not as a separate run | Engine must support 13th month as lines in a regular run (and as a standalone run) |
| SSS | EE share per cutoff = ½ × 5% × MSC, where MSC comes from **monthly compensation = (Basic + Monthly Allowance + Hazard Pay) × 2** | SSS base = total taxable compensation, **split 50/50 per cutoff on a projected monthly amount** |
| PhilHealth | EE share per cutoff = ½ × (5% × monthly **basic** ÷ 2) | PhilHealth base = basic salary only, split 50/50 |
| Pag-IBIG | ₱100 per cutoff (₱200/month cap split) | Split 50/50 |
| Withholding tax | Split into **Salary**, **Incentive (Quarterly)** and **Incentive (Performance)** lines | Engine shows tax per component (see §3) |
| Loans | SSS Loan (Salary, Calamity), HDMF Loan (Salary, Calamity), Advances (Loan, HMO-Dependent) | Loan types seed list; HMO dependent premium is a recurring deduction |
| Attendance deductions | Absences and Tardiness/Undertime, shown with a count | Payslip shows quantity column |
| Footer | Employee acknowledgement + signature line; "Certified correct by" with HR supervisor name and title; form control number | Payslip template config: certifier name/title, form code, acknowledgement text |
| Government IDs | Not printed | Matches our design (no IDs on payslip) ✔ |

All totals on the sample foot exactly: gross taxable + non-taxable = total gross; total deductions = tax + SSS + PhilHealth + Pag-IBIG; net = gross − deductions.

## 2. Reconciliation of statutory lines (verified on the sample)

| Line | Formula that reproduces the printed amount |
|---|---|
| SSS EE | (Basic + MA + HP) × 2 → MSC bracket → × 5% ÷ 2 ✔ |
| PhilHealth EE | Monthly basic × 5% ÷ 2 (EE share) ÷ 2 (cutoffs) ✔ |
| Pag-IBIG EE | min(monthly comp, 10,000) × 2% ÷ 2 ✔ |
| Withholding tax (salary) | (Gross taxable − EE contributions − **₱3,000.00**) → semi-monthly table, 15% bracket ✔ |

### ⚠️ The ₱3,000 exclusion
The printed salary tax is reproduced **only if ₱3,000.00 of this cutoff's "taxable" pay is treated as non-taxable**. Without that, the BIR semi-monthly table gives ₱450.00 more tax than what was withheld. Possible explanations, in order of likelihood:
1. Part of the Monthly Allowance (₱3,000 per cutoff) is treated as **de minimis** (e.g. rice subsidy, uniform, medical cash allowance under the RR 29-2025 ceilings) even though the form lists it under "Gross Taxable Pay".
2. Hazard pay and/or allowance partly exempt under a company tax position.
3. A manual year-end adjustment (annualization refund spread) in this cutoff.

**We need the payroll computation sheet for this cutoff** to know which. The system will make this explicit: every allowance will be split into its de minimis (exempt) part and its taxable part, so the payslip label and the tax computation can't disagree.

## 3. Premium multipliers printed on the form

| Form label | Multiplier | Matches statutory (Labor Code / DOLE) | Note |
|---|---|---|---|
| Regular OT | 1.25 | ✔ | |
| Night Differential | 0.10 | ✔ (premium on top) | |
| Rest Day | 1.30 | ✔ | |
| Rest Day OT | 1.69 | ✔ | |
| Regular Holiday | 2.00 | ✔ for daily-paid | For monthly-paid on factor 261 the unworked 100% is already inside the salary, so worked RH would normally add **1.00** premium. See Q5. |
| Regular Holiday OT | 2.60 | ✔ | |
| RH-RD | 2.60 | ✔ | |
| RH-RD OT | 3.38 | ✔ | |
| Special Holiday | **0.30** | ✔ as *premium only* (monthly-paid base already paid) | Uses the premium-only convention, unlike Regular Holiday's 2.00 |
| Special Holiday OT | 1.69 | ✔ | |
| SH-RD | 1.50 | ✔ | |
| SH-RD OT | 1.95 | ✔ | |
| Special Holiday Rate | **4.00** | ❓ | Not a standard statutory rate. Double regular holiday is 3.00 (worked) / 3.90 (on rest day). Needs explanation (Q6). |

The form mixes two conventions: full rate for regular holidays, premium-only for special holidays. Our engine will store **both** the full multiplier and the base-already-paid flag per salary type, and print whichever convention HR chooses. It must be consistent so monthly-paid employees are neither under- nor double-paid.

## 4. Earning & deduction types to seed (from the form)

**Taxable earnings:** BASIC, MONTHLY_ALLOWANCE (split exempt/taxable), HAZARD_PAY, RETRO_BASIC, RETRO_MA_HP, OT_REG, ND, RD, RD_OT, RH, RH_OT, RH_RD, RH_RD_OT, SH, SH_OT, SH_RD, SH_RD_OT, SH_RATE (TBD), ALW_PULL_OUT, ALW_SUPERVISORY, ALW_RELOCATION, ALW_TRANSPORTATION, INC_QUARTERLY, INC_PERFORMANCE.

**Non-taxable / other benefits (count toward the ₱90,000 cap where applicable):** BONUS, THIRTEENTH_MONTH, LEAVE_CONVERSION, EMPLOYEE_SUBSIDY_ALLOWANCE, ISO_HONORARIUM, MEAL_BENEFIT.

**Deductions:** ABSENCES, TARDINESS_UNDERTIME, WTAX_SALARY, WTAX_INC_QUARTERLY, WTAX_INC_PERFORMANCE, SSS_EE, PHIC_EE, HDMF_EE, SSS_LOAN_SALARY, SSS_LOAN_CALAMITY, HDMF_LOAN_SALARY, HDMF_LOAN_CALAMITY, ADV_LOAN, ADV_HMO_DEPENDENT.

The tax flag on each type (especially ISO Honorarium, Employee Subsidy Allowance, Meal Benefit, Leave Conversion) must be confirmed by the accountant. Leave conversion is only exempt within the de minimis limits for monetized leave, and honoraria are usually taxable.

## 5. What changes in the plan

| Doc | Change |
|---|---|
| 07 Payroll strategy | Contribution practice recorded as **Option C′**: 50/50 per cutoff, SSS on projected monthly taxable compensation and PhilHealth on monthly basic. Still recommend true-up on the 2nd cutoff (Option B) so variable pay (OT, incentives) is captured in the month's SSS. 13th month can be paid inside a regular run. |
| 09 UI/UX | Payslip PDF follows the **existing Careview form layout** (two columns, fixed rows including zero lines, % and # columns, non-taxable block, summary, acknowledgement and signature, certifier, form code) so employees and auditors see something familiar. |
| 12 Questionnaire | Items 7.1, 3.1 and 9.1 partly answered; new questions Q1–Q8 below added. |

## 6. New questions for HR / Payroll

| # | Question |
|---|---|
| Q1 | What is the **₱3,000 per cutoff** excluded from withholding tax? Which allowance(s), and under which de minimis category? |
| Q2 | How was the **13th month** on this payslip computed (basis items and through which date)? It doesn't equal (monthly basic × months worked ÷ 12) at the current rate, so it likely includes a rate change, allowances, or a projection to Dec 31. Please share the computation sheet. |
| Q3 | Is **Dept./Ctr.** a client account or project the employee is assigned to? Is payroll cost billed or allocated per client? |
| Q4 | Is the employee number really `YYYYMMDD + sequence`? Is the date the hire date? |
| Q5 | For **monthly-paid** employees who work on a regular holiday, does the company pay 2.00 on top of the monthly salary (more generous than the law, total effectively 300%), or is 2.00 the total? |
| Q6 | What is **"Special Holiday Rate 4.00"** used for? |
| Q7 | How are quarterly and performance incentives taxed: regular table on the cutoff, or annualized? Why are they withheld on separate lines? |
| Q8 | Should the system payslip **keep the signature/acknowledgement block** (printed and signed), or is electronic acknowledgement in the portal enough? |
