/** DTR (daily time record) import constants. Task 7 adds the field definitions. */

export const DTR_FORMATS = ['A', 'B'] as const;
export type DtrFormat = (typeof DTR_FORMATS)[number];

/** Validation issue codes for DTR import rows (doc 08 §6-7). */
export const DTR_ISSUE_CODES = [
  'UNKNOWN_EMPLOYEE',
  'EMPLOYEE_SEPARATED',
  'INVALID_DATETIME',
  'AMBIGUOUS_DATE',
  'INVALID_TIME',
  'TIME_OUT_BEFORE_IN',
  'OUT_OF_RANGE',
  'PERIOD_LOCKED',
  'DUPLICATE_IN_FILE',
  'ALREADY_IMPORTED',
  'INVALID_LOG_TYPE',
  'PADDED',
  'NUMERIC_EMPLOYEE_NO',
  'MISSING_TYPE',
] as const;
export type DtrIssueCode = (typeof DTR_ISSUE_CODES)[number];
