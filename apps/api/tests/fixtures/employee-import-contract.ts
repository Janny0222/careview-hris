/**
 * The contract between the synthetic import fixtures and the demo seed (Task 13). The fixture
 * script and the tests import this; the demo seed must create exactly these org codes and these
 * baseline employees, or the "rerun as update" and duplicate rows will not behave as expected.
 * Everything here is synthetic.
 */

/** Org records the demo seed must create (codes are matched case-insensitively). */
export const FIXTURE_ORG_CODES = {
  branches: ['BR-A', 'BR-B'],
  departments: ['DEP-ADM', 'DEP-OPS', 'DEP-FIN'],
  positions: ['ACC', 'HRO', 'SUP'],
  costCenters: ['CC-100', 'CC-200'],
  employmentTypes: ['REG', 'PRO', 'CON'],
} as const;

/** A code that must NOT exist in the demo seed (row 44 uses it as an unknown department). */
export const FIXTURE_UNKNOWN_DEPARTMENT = 'NOPE';

/**
 * Employees the demo seed must already hold (the baseline the update rows 39-42 and the
 * duplicate row 48 refer to). Each has an ACTIVE status, REG type, branch BR-A and department
 * DEP-ADM unless noted. No other seeded gov ID or company email may use the `99` prefix or the
 * `@fixture.example.test` domain, which the new rows of the fixture use.
 */
export const FIXTURE_BASELINE_EMPLOYEES = [
  // salary history row from 2026-01-01 at MONTHLY 25000.00 (row 39 raises it from 2027-01-01)
  {
    employeeNo: '0901',
    salaryType: 'MONTHLY',
    baseRate: '25000.00',
    salaryValidFrom: '2026-01-01',
  },
  // MONTHLY 30000.00 from 2026-01-01 (row 40 changes it from 2027-01-16)
  {
    employeeNo: '0902',
    salaryType: 'MONTHLY',
    baseRate: '30000.00',
    salaryValidFrom: '2026-01-01',
  },
  {
    employeeNo: '0903',
    salaryType: 'MONTHLY',
    baseRate: '20000.00',
    salaryValidFrom: '2026-01-01',
  },
  // position HRO from 2026-01-01 (row 42 moves it to ACC from 2027-01-01)
  {
    employeeNo: '0904',
    salaryType: 'MONTHLY',
    baseRate: '22000.00',
    salaryValidFrom: '2026-01-01',
  },
  // SSS 34-1234567-8: row 48 repeats it, so it must be rejected as DUPLICATE_GOV_ID
  {
    employeeNo: '0905',
    salaryType: 'MONTHLY',
    baseRate: '21000.00',
    salaryValidFrom: '2026-01-01',
    sss: '3412345678',
  },
] as const;

export const FIXTURE_SHEET = 'Masterlist';
export const FIXTURE_HEADER_ROW = 4;
export const FIXTURE_DATA_ROWS = 50;

/**
 * Exact expectations for the 50 data rows (1-based data row, sheet row = data row + 4).
 * Cell-level codes are what the parsing library reports; reference and duplicate codes come from
 * validation (Task 8) and are listed so its tests assert the same numbers.
 */
export const FIXTURE_EXPECTED = {
  /** Rows that are valid as new (rows 1-38) or as updates (39-42) under the default settings. */
  invalidRows: [43, 44, 45, 46, 47, 48],
  /** Rows 49-50 repeat employee number 0049: status DUPLICATE (not INVALID), code DUPLICATE_IN_FILE. */
  duplicateRows: [49, 50],
  /** Rows 37-38 have a General numeric employee number: NUMERIC_EMPLOYEE_NO while padLength is 0. */
  numericEmployeeNoRows: [37, 38],
  /** The first code each invalid row must carry. */
  firstCode: {
    43: 'REQUIRED', // last name
    44: 'UNKNOWN_REFERENCE', // department NOPE
    45: 'INVALID_DATE', // 13/45/2020 (AMBIGUOUS_DATE if the mapping left the format on ISO)
    46: 'INVALID_MONEY', // 12,000.505
    47: 'REQUIRED', // Date Hired
    48: 'DUPLICATE_GOV_ID', // SSS of baseline 0905
    49: 'DUPLICATE_IN_FILE',
    50: 'DUPLICATE_IN_FILE',
  },
  /** Rows 39-42 are updates of the baseline employees; 1-38 are creates. */
  updateRows: [39, 40, 41, 42],
  /** Row 39/40 changes a salary from 2027-01-01 / 2027-01-16: one new salary history row each. */
  salaryChangeRows: [39, 40],
  /** The Task 8 stats shape: duplicates are their own status. */
  counts: { total: 50, valid: 40, warning: 2, invalid: 6, duplicate: 2, new: 38, update: 4 },
} as const;

/** The e2e fixture: 5 valid, upsert-safe rows. */
export const E2E_EMPLOYEE_NOS = ['009001', '009002', '009003', '009004', '009005'] as const;
