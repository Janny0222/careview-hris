import {
  EMPLOYEE_IMPORT_FIELDS,
  EMPLOYEE_STATUSES,
  GOV_ID_TYPES,
  SALARY_TYPES,
  type GovIdType,
  type ImportFieldKey,
  type ImportIssueCode,
  type ImportRowAction,
  type ImportRowStatus,
  type OrgKind,
} from '@careview/shared';
import type { ColumnMapping } from '@careview/validation';
import { z } from 'zod';
import { blindIndex, last4 } from '../../utils/crypto.ts';
import type { OrgRefResult } from '../organization/organization.service.ts';
import type { EmployeeRecord } from '../employees/employees.repository.ts';
import type { ImportIssue, LatestHistory } from './imports.repository.ts';
import {
  cellToString,
  FORMULA_NO_VALUE,
  parseDateCell,
  parseEmployeeNoCell,
  parseGovId,
  parseMobile,
  parseMoney,
  type CellValue,
  type DateTextFormat,
} from '../../lib/spreadsheet/index.ts';

/** One data row as read from the sheet. */
export interface SourceRow {
  /** 1-based data row: sheet row minus the header row. */
  rowNo: number;
  cells: CellValue[];
  numFmts: (string | undefined)[];
}

/** Normalized values; a reference field holds the resolved record id. */
export type RowValues = Partial<Record<ImportFieldKey, string | boolean>>;

export interface DiffEntry {
  field: ImportFieldKey;
  from: string | boolean | null;
  to: string | boolean | null;
}

/** What is stored encrypted in `payload_enc`. */
export interface RowPayload {
  values: RowValues;
  /** The text given for each reference field (for display and diffs). */
  labels: Partial<Record<RefField, string>>;
  diff: DiffEntry[];
}

export interface ValidatedRow {
  rowNo: number;
  employeeNo: string | null;
  status: ImportRowStatus;
  action: ImportRowAction;
  issues: ImportIssue[];
  payload: RowPayload;
  /** The original cells as text, for the error report. */
  cells: string[];
}

/** Everything validation needs from the outside world. */
export interface ValidationContext {
  mapping: ColumnMapping;
  dateFormat: DateTextFormat;
  date1904: boolean;
  padLength: number;
  numberPattern: RegExp | null;
  /** Asia/Manila calendar date. */
  today: string;
  resolveRef(kind: OrgKind, value: string): Promise<OrgRefResult>;
  employeesByNo(nos: string[]): Promise<Map<string, { id: string; archived: boolean }>>;
  employeesByGovHash(type: GovIdType, hashes: string[]): Promise<Map<string, string>>;
  employeesByCompanyEmail(emails: string[]): Promise<Map<string, string>>;
  findRecord(employeeId: string): Promise<EmployeeRecord | null>;
  govIdHashes(employeeId: string): Promise<Partial<Record<GovIdType, string | null>>>;
  latestHistory(employeeId: string): Promise<LatestHistory>;
}

const REF_FIELDS = {
  branch: 'branches',
  department: 'departments',
  position: 'positions',
  costCenter: 'cost-centers',
  employmentType: 'employment-types',
} as const satisfies Partial<Record<ImportFieldKey, OrgKind>>;
type RefField = keyof typeof REF_FIELDS;

const TEXT_FIELDS = ['lastName', 'firstName', 'middleName', 'suffix'] as const;
const DATE_FIELDS = ['birthDate', 'dateHired', 'effectiveDate', 'salaryEffectiveDate'] as const;
const EMAIL_FIELDS = ['companyEmail', 'personalEmail'] as const;
const PERSONAL_DIFF = [
  'lastName',
  'firstName',
  'middleName',
  'suffix',
  'birthDate',
  'companyEmail',
  'personalEmail',
  'mobile',
] as const;
const SALARY_FIELDS = ['salaryType', 'salaryRate', 'minimumWageEarner'] as const;
const WARNINGS: ReadonlySet<ImportIssueCode> = new Set(['PADDED', 'NUMERIC_EMPLOYEE_NO']);
const LOOKUP_CHUNK = 1000;

const LABEL = Object.fromEntries(EMPLOYEE_IMPORT_FIELDS.map((f) => [f.key, f.label])) as Record<
  ImportFieldKey,
  string
>;
const FIELD_ORDER = new Map(EMPLOYEE_IMPORT_FIELDS.map((f, i) => [f.key as string, i]));
const emailSchema = z.email();

const issue = (code: ImportIssueCode, field: ImportFieldKey, message: string): ImportIssue => ({
  code,
  field,
  message,
});

/** Messages name the column only; they never echo a cell value (gov IDs must not leak). */
const MESSAGES: Partial<Record<ImportIssueCode, (label: string) => string>> = {
  REQUIRED: (l) => `${l} is required`,
  INVALID_FORMAT: (l) => `${l} is not in a valid format`,
  INVALID_DATE: (l) => `${l} is not a valid date`,
  AMBIGUOUS_DATE: (l) => `${l} is ambiguous; choose a date format in the mapping or use YYYY-MM-DD`,
  INVALID_MONEY: (l) => `${l} must be an amount above zero with up to 2 decimals`,
  INVALID_EMAIL: (l) => `${l} is not a valid email address`,
  INVALID_MOBILE: (l) => `${l} must be 09XXXXXXXXX or +639XXXXXXXXX`,
  INVALID_GOV_ID: (l) => `${l} does not have the right number of digits`,
  AGE_OUT_OF_RANGE: (l) => `${l} gives an age outside 15 to 100`,
  PATTERN_MISMATCH: (l) => `${l} does not match the required format`,
  FORMULA_NO_VALUE: (l) => `${l} is a formula with no saved value; save the file in Excel first`,
  UNKNOWN_REFERENCE: (l) => `${l} does not match any active record`,
  AMBIGUOUS_REF: (l) => `${l} matches more than one record; use the code`,
  DUPLICATE_IN_FILE: (l) => `${l} appears on more than one row of this file`,
  DUPLICATE_GOV_ID: (l) => `${l} already belongs to another employee`,
  DUPLICATE_EMAIL: (l) => `${l} already belongs to another employee`,
  SALARY_EFFECTIVE_DATE_REQUIRED: () => 'A salary change needs a Salary Effective Date',
  SALARY_BEFORE_HIRE: () => 'Salary Effective Date is earlier than Date Hired',
  EFFECTIVE_DATE_CONFLICT: (l) => `${l} is earlier than the latest recorded change`,
  PADDED: (l) => `${l} was a number; leading zeros were added`,
  NUMERIC_EMPLOYEE_NO: (l) => `${l} was a number and may have lost its leading zeros`,
};

const fieldIssue = (code: ImportIssueCode, field: ImportFieldKey) =>
  issue(code, field, (MESSAGES[code] ?? ((l: string) => `${l} is not valid`))(LABEL[field]));

const isBlank = (v: CellValue) => v === null || (typeof v === 'string' && v.trim() === '');

function ageOn(birth: string, today: string): number {
  const [by, bm, bd] = birth.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

function parseFlag(v: CellValue): boolean | null {
  if (typeof v === 'boolean') return v;
  const s = cellToString(v).toLowerCase();
  if (['y', 'yes', 'true', '1'].includes(s)) return true;
  if (['n', 'no', 'false', '0'].includes(s)) return false;
  return null;
}

/** `Active`, `On Leave` or `ON_LEAVE` -> `ON_LEAVE`. */
const enumText = (v: CellValue) =>
  cellToString(v)
    .toUpperCase()
    .replace(/[\s-]+/g, '_');

interface Normalized {
  rowNo: number;
  values: RowValues;
  labels: Partial<Record<RefField, string>>;
  issues: ImportIssue[];
  /** Fields that had a cell value (valid or not). */
  present: Set<ImportFieldKey>;
  cells: string[];
}

async function normalizeRow(row: SourceRow, ctx: ValidationContext): Promise<Normalized> {
  const out: Normalized = {
    rowNo: row.rowNo,
    values: {},
    labels: {},
    issues: [],
    present: new Set(),
    cells: row.cells.map(cellToString),
  };
  for (const [key, col] of Object.entries(ctx.mapping) as [ImportFieldKey, number][]) {
    const raw = row.cells[col] ?? null;
    if (isBlank(raw)) continue;
    out.present.add(key);
    if (raw === FORMULA_NO_VALUE) {
      out.issues.push(fieldIssue('FORMULA_NO_VALUE', key));
      continue;
    }
    const bad = (code: ImportIssueCode) => out.issues.push(fieldIssue(code, key));
    const set = (v: string | boolean) => (out.values[key] = v);

    if (key === 'employeeNo') {
      const parsed = parseEmployeeNoCell(raw, {
        numFmt: row.numFmts[col],
        padLength: ctx.padLength,
      });
      if (parsed.value === '') continue;
      if (parsed.value.length > 40) bad('INVALID_FORMAT');
      else if (ctx.numberPattern && !ctx.numberPattern.test(parsed.value)) bad('PATTERN_MISMATCH');
      else set(parsed.value);
      if (parsed.warning) bad(parsed.warning);
    } else if ((TEXT_FIELDS as readonly string[]).includes(key)) {
      const s = cellToString(raw);
      if (s.length > 100) bad('INVALID_FORMAT');
      else set(s);
    } else if ((DATE_FIELDS as readonly string[]).includes(key)) {
      const d = parseDateCell(raw, { date1904: ctx.date1904, textFormat: ctx.dateFormat });
      if (!d.ok) bad(d.code);
      else if (key === 'birthDate') {
        const age = ageOn(d.date, ctx.today);
        if (age < 15 || age > 100) bad('AGE_OUT_OF_RANGE');
        else set(d.date);
      } else set(d.date);
    } else if (key in REF_FIELDS) {
      const text = cellToString(raw);
      const ref = await ctx.resolveRef(REF_FIELDS[key as RefField], text);
      out.labels[key as RefField] = text;
      if (ref.status === 'found') set(ref.id);
      else bad(ref.status === 'ambiguous' ? 'AMBIGUOUS_REF' : 'UNKNOWN_REFERENCE');
    } else if (key === 'employmentStatus') {
      const s = enumText(raw);
      if ((EMPLOYEE_STATUSES as readonly string[]).includes(s)) set(s);
      else bad('INVALID_FORMAT');
    } else if (key === 'salaryType') {
      const s = enumText(raw);
      if ((SALARY_TYPES as readonly string[]).includes(s)) set(s);
      else bad('INVALID_FORMAT');
    } else if (key === 'salaryRate') {
      const m = parseMoney(raw);
      if (m.ok) set(m.value);
      else bad('INVALID_MONEY');
    } else if ((EMAIL_FIELDS as readonly string[]).includes(key)) {
      const s = cellToString(raw).toLowerCase();
      if (s.length <= 320 && emailSchema.safeParse(s).success) set(s);
      else bad('INVALID_EMAIL');
    } else if (key === 'mobile') {
      const m = parseMobile(typeof raw === 'number' ? `0${raw}` : raw);
      if (m) set(m);
      else bad('INVALID_MOBILE');
    } else if ((GOV_ID_TYPES as readonly string[]).includes(key)) {
      const g = parseGovId(key as GovIdType, raw);
      if (g.ok) set(g.digits);
      else bad('INVALID_GOV_ID');
    } else if (key === 'minimumWageEarner') {
      const flag = parseFlag(raw);
      if (flag === null) bad('INVALID_FORMAT');
      else set(flag);
    }
  }
  return out;
}

async function inChunks<T, K, V>(
  items: T[],
  fn: (chunk: T[]) => Promise<Map<K, V>>,
): Promise<Map<K, V>> {
  const out = new Map<K, V>();
  for (let i = 0; i < items.length; i += LOOKUP_CHUNK) {
    for (const [k, v] of await fn(items.slice(i, i + LOOKUP_CHUNK))) out.set(k, v);
  }
  return out;
}

/** Rows that share a key, for in-file duplicate detection. */
function repeated<T>(rows: Normalized[], keyOf: (r: Normalized) => T | undefined): Set<Normalized> {
  const seen = new Map<T, Normalized[]>();
  for (const r of rows) {
    const k = keyOf(r);
    if (k === undefined) continue;
    seen.set(k, [...(seen.get(k) ?? []), r]);
  }
  return new Set([...seen.values()].filter((g) => g.length > 1).flat());
}

const str = (v: string | boolean | undefined) => (v === undefined ? undefined : String(v));
const maskLast4 = (l4: string | null | undefined) => (l4 ? `****${l4}` : null);

/**
 * The changes an update row would make. Personal fields and gov IDs compare with the employee
 * row; the dated groups (assignment, status, salary) compare with the latest history row of each,
 * which may be future-dated: that is the row a new change follows (Decision 11).
 */
async function diffFor(
  n: Normalized,
  employeeId: string,
  latest: LatestHistory,
  ctx: ValidationContext,
): Promise<DiffEntry[]> {
  const rec = await ctx.findRecord(employeeId);
  if (!rec) return [];
  const diff: DiffEntry[] = [];
  const v = n.values;
  for (const f of PERSONAL_DIFF) {
    if (v[f] === undefined) continue;
    const from = (rec[f] ?? null) as string | null;
    // Emails are citext in the database and lower-cased here.
    const same = f.endsWith('Email') ? from?.toLowerCase() === v[f] : from === v[f];
    if (!same) diff.push({ field: f, from, to: v[f] });
  }
  for (const f of Object.keys(REF_FIELDS) as RefField[]) {
    if (v[f] === undefined) continue;
    const current = latest.employment?.[f] ?? null;
    if (current?.id !== v[f]) {
      diff.push({ field: f, from: current?.code ?? null, to: n.labels[f]! });
    }
  }
  const status = latest.status?.status ?? null;
  if (v.employmentStatus !== undefined && v.employmentStatus !== status) {
    diff.push({ field: 'employmentStatus', from: status, to: v.employmentStatus });
  }
  const salaryLatest = {
    salaryType: latest.salary?.salaryType ?? null,
    salaryRate: latest.salary?.baseRate ?? null,
    minimumWageEarner: latest.salary?.isMinimumWageEarner ?? null,
  };
  for (const f of SALARY_FIELDS) {
    if (v[f] !== undefined && v[f] !== salaryLatest[f]) {
      diff.push({ field: f, from: salaryLatest[f], to: v[f] });
    }
  }
  const hashes = GOV_ID_TYPES.some((t) => v[t] !== undefined)
    ? await ctx.govIdHashes(employeeId)
    : {};
  for (const t of GOV_ID_TYPES) {
    const digits = str(v[t]);
    if (digits === undefined || hashes[t] === blindIndex(`${t}:${digits}`)) continue;
    // Gov IDs only ever show their last four digits.
    diff.push({ field: t, from: maskLast4(rec.govIdsLast4[t]), to: maskLast4(last4(digits)) });
  }
  return diff;
}

const ASSIGNMENT_FIELDS = Object.keys(REF_FIELDS) as RefField[];

/**
 * Effective-date rules for each dated group that changes compared with its latest history row:
 * - a date earlier than the latest row's `valid_from` is EFFECTIVE_DATE_CONFLICT (a revert of a
 *   future-dated value counts as a change, so it is reported, never silently dropped);
 * - the change needs its date (Effective Date, or Salary Effective Date).
 * An unchanged group writes nothing at commit, so its date is not checked: re-importing a full
 * masterlist that still carries the original effective dates is valid.
 */
function checkUpdateDates(n: Normalized, diff: DiffEntry[], latest: LatestHistory): void {
  const changed = new Set(diff.map((d) => d.field as string));
  const groups = [
    {
      fields: ASSIGNMENT_FIELDS,
      dateField: 'effectiveDate' as const,
      latestFrom: latest.employment?.validFrom,
      missing: 'REQUIRED' as const,
    },
    {
      fields: ['employmentStatus'] as const,
      dateField: 'effectiveDate' as const,
      latestFrom: latest.status?.validFrom,
      missing: 'REQUIRED' as const,
    },
    {
      fields: SALARY_FIELDS,
      dateField: 'salaryEffectiveDate' as const,
      latestFrom: latest.salary?.validFrom,
      missing: 'SALARY_EFFECTIVE_DATE_REQUIRED' as const,
    },
  ];
  const reported = new Set<string>();
  const report = (code: ImportIssueCode, field: ImportFieldKey) => {
    if (reported.has(`${code}:${field}`)) return;
    reported.add(`${code}:${field}`);
    n.issues.push(fieldIssue(code, field));
  };
  for (const g of groups) {
    if (!g.fields.some((f) => changed.has(f))) continue;
    const date = str(n.values[g.dateField]);
    if (date !== undefined) {
      if (g.latestFrom && date < g.latestFrom) report('EFFECTIVE_DATE_CONFLICT', g.dateField);
    } else if (!n.present.has(g.dateField)) {
      report(g.missing, g.dateField);
    }
  }
}

function statusOf(issues: ImportIssue[]): ImportRowStatus {
  if (issues.some((i) => i.code === 'DUPLICATE_IN_FILE')) return 'DUPLICATE';
  if (issues.some((i) => !WARNINGS.has(i.code))) return 'INVALID';
  return issues.length > 0 ? 'WARNING' : 'VALID';
}

/** In-file duplicates first, then the rest in column order. */
function sortIssues(issues: ImportIssue[]): ImportIssue[] {
  const rank = (i: ImportIssue) =>
    i.code === 'DUPLICATE_IN_FILE' ? -1 : (FIELD_ORDER.get(i.field ?? '') ?? 999);
  return issues
    .map((i, at) => ({ i, at }))
    .sort((a, b) => rank(a.i) - rank(b.i) || a.at - b.at)
    .map((x) => x.i);
}

/**
 * Normalizes every row, resolves references, looks up existing employees (by number, gov-ID
 * blind index and company email), finds in-file duplicates (every row of a repeated employee
 * number, gov ID or company email is DUPLICATE, doc 08 §6), applies the create/update rules and
 * builds the diff of each update. `onProgress` gets 0-100 over the rows.
 */
export async function validateRows(
  rows: SourceRow[],
  ctx: ValidationContext,
  onProgress: (pct: number) => Promise<void> = async () => undefined,
): Promise<ValidatedRow[]> {
  const normalized: Normalized[] = [];
  for (const [i, row] of rows.entries()) {
    normalized.push(await normalizeRow(row, ctx));
    if (i % 500 === 499) await onProgress(((i + 1) / rows.length) * 50);
  }

  const nos = [
    ...new Set(normalized.map((n) => str(n.values.employeeNo)).filter((s) => s !== undefined)),
  ];
  const existing = await inChunks(nos, (c) => ctx.employeesByNo(c));
  const govOwners = new Map<GovIdType, Map<string, string>>();
  for (const t of GOV_ID_TYPES) {
    const hashes = [
      ...new Set(
        normalized.flatMap((n) =>
          n.values[t] === undefined ? [] : [blindIndex(`${t}:${n.values[t]}`)],
        ),
      ),
    ];
    govOwners.set(t, await inChunks(hashes, (c) => ctx.employeesByGovHash(t, c)));
  }
  const emails = [
    ...new Set(
      normalized.flatMap((n) =>
        n.values.companyEmail === undefined ? [] : [String(n.values.companyEmail)],
      ),
    ),
  ];
  const emailOwners = await inChunks(emails, (c) => ctx.employeesByCompanyEmail(c));

  // In-file duplicates: every row involved is marked.
  const dupNo = repeated(normalized, (n) => str(n.values.employeeNo));
  const dupEmail = repeated(normalized, (n) => str(n.values.companyEmail));
  const dupGov = GOV_ID_TYPES.map(
    (t) => [t, repeated(normalized, (n) => str(n.values[t]))] as const,
  );

  const out: ValidatedRow[] = [];
  for (const [i, n] of normalized.entries()) {
    const employeeNo = str(n.values.employeeNo) ?? null;
    const found = employeeNo ? existing.get(employeeNo) : undefined;
    const action: ImportRowAction = found ? 'UPDATE' : 'CREATE';

    if (dupNo.has(n)) n.issues.push(fieldIssue('DUPLICATE_IN_FILE', 'employeeNo'));
    if (dupEmail.has(n)) n.issues.push(fieldIssue('DUPLICATE_IN_FILE', 'companyEmail'));
    for (const [t, set] of dupGov)
      if (set.has(n)) n.issues.push(fieldIssue('DUPLICATE_IN_FILE', t));

    for (const t of GOV_ID_TYPES) {
      if (n.values[t] === undefined) continue;
      const owner = govOwners.get(t)!.get(blindIndex(`${t}:${n.values[t]}`));
      if (owner && owner !== found?.id) n.issues.push(fieldIssue('DUPLICATE_GOV_ID', t));
    }
    if (n.values.companyEmail !== undefined) {
      const owner = emailOwners.get(String(n.values.companyEmail));
      if (owner && owner !== found?.id)
        n.issues.push(fieldIssue('DUPLICATE_EMAIL', 'companyEmail'));
    }

    let diff: DiffEntry[] = [];
    if (!found) {
      for (const f of EMPLOYEE_IMPORT_FIELDS) {
        if (f.requiredOnCreate && !n.present.has(f.key))
          n.issues.push(fieldIssue('REQUIRED', f.key));
      }
      // A new hire's salary starts at the Salary Effective Date, or Date Hired when it is blank
      // (as the commit does). A later date is allowed (only current pay is known for legacy
      // staff); an earlier one would give pay before the hire.
      const hired = str(n.values.dateHired);
      const salaryFrom = str(n.values.salaryEffectiveDate);
      if (hired !== undefined && salaryFrom !== undefined && salaryFrom < hired) {
        n.issues.push(fieldIssue('SALARY_BEFORE_HIRE', 'salaryEffectiveDate'));
      }
    } else if (found.archived) {
      n.issues.push(
        issue('EXISTS', 'employeeNo', 'Employee Number belongs to an archived employee'),
      );
    } else {
      const latest = await ctx.latestHistory(found.id);
      diff = await diffFor(n, found.id, latest, ctx);
      checkUpdateDates(n, diff, latest);
    }

    const issues = sortIssues(n.issues);
    out.push({
      rowNo: n.rowNo,
      employeeNo,
      status: statusOf(issues),
      action: found && diff.length === 0 ? 'NONE' : action,
      issues,
      payload: { values: n.values, labels: n.labels, diff },
      cells: n.cells,
    });
    if (i % 500 === 499) await onProgress(50 + ((i + 1) / normalized.length) * 50);
  }
  return out;
}
