/** DTR (daily time record) import constants. */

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
  /** Format B: the day was imported before with different times or break (F12). */
  'SUMMARY_CHANGED',
] as const;
export type DtrIssueCode = (typeof DTR_ISSUE_CODES)[number];

/** A mappable DTR import column; `aliases[0]` is the template label (doc 08 §2.2-2.3). */
export interface DtrImportField<K extends string = string> {
  key: K;
  label: string;
  aliases: string[];
  required: boolean;
}

const field = <K extends string>(
  key: K,
  label: string,
  required: boolean,
  aliases: string[] = [],
): DtrImportField<K> => ({ key, label, aliases: [label, ...aliases], required });

const EMPLOYEE_NO_ALIASES = [
  'Emp No',
  'Employee ID',
  'ID No.',
  'AC-No.',
  'User ID',
  'Employee No',
  'Emp ID',
];

/** Format A: one row per raw biometric punch. */
export const DTR_RAW_FIELDS = [
  field('employeeNo', 'Employee Number', true, EMPLOYEE_NO_ALIASES),
  field('timestamp', 'Timestamp', true, [
    'Date/Time',
    'Punch Time',
    'Check Time',
    'DateTime',
    'Date Time',
    'Time',
  ]),
  field('logType', 'Log Type', false, ['State', 'In/Out', 'Punch Type', 'Check Type', 'Type']),
  field('deviceId', 'Device ID', false, ['Device', 'Device No', 'Machine No', 'Terminal']),
] as const;
export type DtrRawFieldKey = (typeof DTR_RAW_FIELDS)[number]['key'];

/** Format B: one row per employee per day with the times already paired. */
export const DTR_DAILY_FIELDS = [
  field('employeeNo', 'Employee Number', true, EMPLOYEE_NO_ALIASES),
  field('date', 'Date', true, ['Work Date', 'Day', 'DTR Date']),
  field('timeIn', 'Time In', true, ['Clock In', 'In', 'Time-In', 'Check In']),
  field('timeOut', 'Time Out', true, ['Clock Out', 'Out', 'Time-Out', 'Check Out']),
  field('breakMinutes', 'Break Minutes', false, ['Break', 'Break (min)', 'Break Mins']),
  field('remarks', 'Remarks', false, ['Remark', 'Notes', 'Note']),
] as const;
export type DtrDailyFieldKey = (typeof DTR_DAILY_FIELDS)[number]['key'];

export type DtrFieldKey = DtrRawFieldKey | DtrDailyFieldKey;

export const DTR_FIELDS_BY_FORMAT = {
  A: DTR_RAW_FIELDS,
  B: DTR_DAILY_FIELDS,
} as const;

/** Alias matches a row needs to count as a DTR header (the employee import needs 3). */
export const DTR_MIN_HEADER_MATCHES = 2;

/** Template file names (doc 08 §2.2-2.3). */
export const DTR_TEMPLATE_FILE_NAMES = {
  A: 'careview-dtr-raw-template.xlsx',
  B: 'careview-dtr-daily-template.xlsx',
} as const satisfies Record<DtrFormat, string>;

/** Mapping profile kind of each DTR format (`import_mapping_profiles.kind`). */
export const DTR_PROFILE_KINDS = { A: 'DTR_A', B: 'DTR_B' } as const satisfies Record<
  DtrFormat,
  string
>;
export type DtrProfileKind = (typeof DTR_PROFILE_KINDS)[DtrFormat];

/** The device id of the logs a Format B (daily summary) row becomes (Decision 14). */
export const DTR_SUMMARY_DEVICE_ID = 'SUMMARY';

/**
 * The void reason prefix an import uses to supersede (and later restore) a summary log. Reserved:
 * a manual void reason may not start with it (case-insensitive).
 */
export const DTR_SUPERSEDED_VOID_PREFIX = 'superseded by batch ';

/**
 * Stats of a DTR batch. The first seven fields are ROW counts and keep their validation meaning
 * after the commit (doc 08 §7): `unknownEmployee` rows are INVALID and counted in `invalid` too;
 * `alreadyImported` rows (every log already stored) are WARNING and counted in `warning` too.
 * The commit recounts them from the staged rows, so a row on a date locked after validation
 * moves to `invalid` (PERIOD_LOCKED).
 *
 * The `logs*` fields are LOG counts, set once the commit has run (COMPLETED, or FAILED part
 * way): logs this batch inserted, logs of its committed rows whose idempotency key was already
 * stored (skipped, Decision 15), stored logs without an employee it linked to the matched
 * employee, and logs it voided as superseded or un-voided as restored (Format B).
 */
export interface DtrImportStats {
  total: number;
  valid: number;
  warning: number;
  invalid: number;
  duplicate: number;
  unknownEmployee: number;
  alreadyImported: number;
  logsInserted?: number;
  logsAlreadyStored?: number;
  logsLinked?: number;
  logsSuperseded?: number;
  logsRestored?: number;
}

/** A day of the import preview calendar strip (doc 08 §8). */
export const DTR_PREVIEW_DAY_STATUSES = [
  'complete',
  'incomplete',
  'missing',
  'rest',
  'holiday',
] as const;
export type DtrPreviewDayStatus = (typeof DTR_PREVIEW_DAY_STATUSES)[number];
