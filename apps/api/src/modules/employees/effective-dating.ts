import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import { AppError } from '../../utils/app-error.ts';

/** A history row as Postgres returns it (snake_case columns; dates as `YYYY-MM-DD` strings). */
export type Row = Record<string, unknown>;

export type HistoryTable = 'employment_history' | 'employee_status_history' | 'salary_history';

export interface EffectiveChange {
  kind: 'inserted' | 'corrected' | 'unchanged';
  /** The latest row before the change (null for an employee's first row). */
  before: Row | null;
  /** The row now covering `validFrom`. */
  after: Row;
}

interface DatedTable {
  table: string;
  /** Columns a change may set. */
  columns: readonly string[];
  /** Columns that decide whether a change is a no-op; null: every change is a change. */
  compare: readonly string[] | null;
  /** Extra filter for the rows this timeline is made of. */
  scope?: string;
}

const HISTORY: Record<HistoryTable, DatedTable> = {
  employment_history: {
    table: 'employment_history',
    columns: [
      'branch_id',
      'department_id',
      'position_id',
      'cost_center_id',
      'employment_type_id',
      'change_reason',
    ],
    compare: ['branch_id', 'department_id', 'position_id', 'cost_center_id', 'employment_type_id'],
  },
  employee_status_history: {
    table: 'employee_status_history',
    columns: ['status', 'reason'],
    compare: ['status'],
  },
  salary_history: {
    table: 'salary_history',
    columns: [
      'salary_type',
      'base_rate',
      'is_minimum_wage_earner',
      'reason',
      'source',
      'import_batch_id',
    ],
    compare: ['salary_type', 'base_rate', 'is_minimum_wage_earner'],
  },
};

/** The primary payroll account timeline (one primary account at a time). */
export const PRIMARY_BANK_ACCOUNT: DatedTable = {
  table: 'employee_bank_accounts',
  columns: ['bank_name', 'account_name', 'account_no_enc', 'account_no_last4', 'is_primary'],
  // The ciphertext differs on every write, so a resubmission is always recorded.
  compare: null,
  scope: 'is_primary AND archived_at IS NULL',
};

const effectiveDateConflict = () =>
  new AppError(
    409,
    'EFFECTIVE_DATE_CONFLICT',
    'A change can only start on or after the latest effective date',
  );

/** Maps an exclusion violation (overlapping effective dates, `23P01`) to 409; passes the rest. */
export function mapEffectiveDateError(err: unknown): unknown {
  const e = err as { parent?: { code?: string }; original?: { code?: string } } | null;
  const code = e?.parent?.code ?? e?.original?.code;
  return code === '23P01' ? effectiveDateConflict() : err;
}

/** `25000`, `25000.0` and `25000.00` are one amount; compared as text, never as a JS number. */
function normalizeMoney(v: string): string {
  const [int = '0', frac = ''] = v.split('.');
  return `${int.replace(/^0+(?=\d)/, '')}.${frac.padEnd(2, '0')}`;
}

function comparable(col: string, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (col === 'base_rate') return normalizeMoney(String(v));
  return v;
}

/**
 * Applies a dated change to one timeline (Decision 11), inside `t`:
 * - locks the employee row, so changes to one employee serialize;
 * - before the latest row's `valid_from` → 409 EFFECTIVE_DATE_CONFLICT;
 * - on the same date → corrects that row in place;
 * - later → closes the latest row the day before and appends an open-ended row;
 * - identical values while the latest row covers `validFrom` → `unchanged`, nothing written.
 * `values` is keyed by column. An exclusion violation (`23P01`) also becomes the 409.
 */
export async function applyDatedChange(
  cfg: DatedTable,
  employeeId: string,
  validFrom: string,
  values: Record<string, unknown>,
  t: Transaction,
  actorId: string | null = null,
): Promise<EffectiveChange> {
  for (const col of Object.keys(values)) {
    if (!cfg.columns.includes(col)) throw new Error(`${cfg.table} has no settable column ${col}`);
  }
  const q = (sql: string, replacements: Record<string, unknown>) =>
    sequelize.query<Row>(sql, { replacements, type: QueryTypes.SELECT, transaction: t });
  try {
    const locked = await q('SELECT id FROM employees WHERE id = :employeeId FOR UPDATE', {
      employeeId,
    });
    if (locked.length === 0) throw new AppError(404, 'NOT_FOUND', 'Employee not found');

    const [latest] = await q(
      `SELECT * FROM ${cfg.table} WHERE employee_id = :employeeId
       ${cfg.scope ? `AND ${cfg.scope}` : ''} ORDER BY valid_from DESC LIMIT 1`,
      { employeeId },
    );
    const latestFrom = latest?.valid_from as string | undefined;
    const latestTo = (latest?.valid_to ?? null) as string | null;
    if (latest && latestFrom! > validFrom) throw effectiveDateConflict();

    const covers = latest !== undefined && (latestTo === null || latestTo >= validFrom);
    if (
      covers &&
      cfg.compare !== null &&
      cfg.compare.every((c) => comparable(c, values[c]) === comparable(c, latest[c]))
    ) {
      return { kind: 'unchanged', before: latest, after: latest };
    }

    const cols = Object.keys(values);
    const replacements: Record<string, unknown> = { employeeId, validFrom, actorId };
    cols.forEach((c) => (replacements[`v_${c}`] = values[c] ?? null));
    const touched = 'version = version + 1, updated_at = now(), updated_by = :actorId';

    if (latest && latestFrom === validFrom) {
      const sets = cols.map((c) => `${c} = :v_${c}`);
      const [after] = await q(
        `UPDATE ${cfg.table} SET ${[...sets, touched].join(', ')} WHERE id = :id RETURNING *`,
        { ...replacements, id: latest.id },
      );
      return { kind: 'corrected', before: latest, after: after! };
    }

    if (covers) {
      await q(
        `UPDATE ${cfg.table} SET valid_to = CAST(:validFrom AS date) - 1, ${touched}
         WHERE id = :id RETURNING id`,
        { ...replacements, id: latest!.id },
      );
    }
    const [after] = await q(
      `INSERT INTO ${cfg.table}
         (employee_id, valid_from, ${cols.map((c) => `${c}, `).join('')}created_by, updated_by)
       VALUES (:employeeId, :validFrom, ${cols.map((c) => `:v_${c}, `).join('')}:actorId, :actorId)
       RETURNING *`,
      replacements,
    );
    return { kind: 'inserted', before: latest ?? null, after: after! };
  } catch (err) {
    throw mapEffectiveDateError(err);
  }
}

/** True when `values` matches `latest` on every column that decides a change of `table`. */
export function sameAsLatest(
  table: HistoryTable,
  latest: Row | null,
  values: Record<string, unknown>,
): boolean {
  if (!latest) return false;
  return HISTORY[table].compare!.every(
    (c) => comparable(c, values[c]) === comparable(c, latest[c]),
  );
}

/** The latest row (by `valid_from`, possibly future-dated) of one history table, or null. */
export async function latestHistoryRow(
  table: HistoryTable,
  employeeId: string,
  t: Transaction,
): Promise<Row | null> {
  const rows = await sequelize.query<Row>(
    `SELECT * FROM ${HISTORY[table].table} WHERE employee_id = :employeeId
     ORDER BY valid_from DESC LIMIT 1`,
    { replacements: { employeeId }, type: QueryTypes.SELECT, transaction: t },
  );
  return rows[0] ?? null;
}

/** {@link applyDatedChange} for the three effective-dated history tables. */
export function applyEffectiveChange(
  table: HistoryTable,
  employeeId: string,
  validFrom: string,
  values: Record<string, unknown>,
  t: Transaction,
  actorId: string | null = null,
): Promise<EffectiveChange> {
  return applyDatedChange(HISTORY[table], employeeId, validFrom, values, t, actorId);
}
