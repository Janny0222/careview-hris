import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';
import type { PeriodDto } from './periods.models.ts';

type Row = Record<string, unknown>;

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});

const SELECT = `id, code, frequency,
  to_char(start_date, 'YYYY-MM-DD') AS "startDate",
  to_char(end_date, 'YYYY-MM-DD') AS "endDate",
  to_char(pay_date, 'YYYY-MM-DD') AS "payDate",
  attendance_status AS "attendanceStatus",
  approved_by AS "approvedBy", approved_at AS "approvedAt", version`;

function toDto(row: Row): PeriodDto {
  const approvedAt = row.approvedAt as Date | null;
  return { ...row, approvedAt: approvedAt ? approvedAt.toISOString() : null } as PeriodDto;
}

export interface PeriodFields {
  code: string;
  frequency: string;
  startDate: string;
  endDate: string;
  payDate: string | null;
}

const COLUMNS: Record<keyof PeriodFields, string> = {
  code: 'code',
  frequency: 'frequency',
  startDate: 'start_date',
  endDate: 'end_date',
  payDate: 'pay_date',
};

export const periodsRepository = {
  /** The period covering `date` (any status), the latest start when periods overlap; null when none. */
  async covering(date: string): Promise<PeriodDto | null> {
    const rows = await sequelize.query<Row>(
      `SELECT ${SELECT} FROM payroll_periods
       WHERE start_date <= :date AND end_date >= :date
       ORDER BY start_date DESC, id LIMIT 1`,
      { replacements: { date }, type: QueryTypes.SELECT },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  /** Periods overlapping `[from, to]` (either bound optional), oldest first. */
  async list(opts: { from?: string; to?: string; status?: string }): Promise<PeriodDto[]> {
    const where: string[] = [];
    const replacements: Record<string, unknown> = {};
    if (opts.from !== undefined) {
      where.push('end_date >= :from');
      replacements.from = opts.from;
    }
    if (opts.to !== undefined) {
      where.push('start_date <= :to');
      replacements.to = opts.to;
    }
    if (opts.status !== undefined) {
      where.push('attendance_status = :status');
      replacements.status = opts.status;
    }
    const rows = await sequelize.query<Row>(
      `SELECT ${SELECT} FROM payroll_periods
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY start_date, id`,
      { replacements, type: QueryTypes.SELECT },
    );
    return rows.map(toDto);
  },

  /** Row-locks the period for the rest of the transaction. */
  async lock(id: string, transaction: Transaction): Promise<PeriodDto | null> {
    const rows = await sequelize.query<Row>(
      `SELECT ${SELECT} FROM payroll_periods WHERE id = :id FOR UPDATE`,
      { replacements: { id }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  async insert(
    values: PeriodFields,
    actorId: string,
    transaction: Transaction,
  ): Promise<PeriodDto> {
    const rows = await sequelize.query<Row>(
      `INSERT INTO payroll_periods
         (code, frequency, start_date, end_date, pay_date, created_by, updated_by)
       VALUES (:code, :frequency, :startDate, :endDate, :payDate, :actorId, :actorId)
       RETURNING ${SELECT}`,
      { replacements: { ...values, actorId }, type: QueryTypes.SELECT, transaction },
    );
    return toDto(rows[0]!);
  },

  /** Conditional update: null when the stored version is not `version`. */
  async update(
    id: string,
    version: number,
    changes: Partial<PeriodFields>,
    actorId: string,
    transaction: Transaction,
  ): Promise<PeriodDto | null> {
    const sets: string[] = [];
    const replacements: Record<string, unknown> = { id, version, actorId };
    for (const [key, col] of Object.entries(COLUMNS)) {
      const value = changes[key as keyof PeriodFields];
      if (value === undefined) continue;
      sets.push(`${col} = :${key}`);
      replacements[key] = value;
    }
    const rows = await sequelize.query<Row>(
      `UPDATE payroll_periods SET ${sets.join(', ')}, version = version + 1,
         updated_at = now(), updated_by = :actorId
       WHERE id = :id AND version = :version
       RETURNING ${SELECT}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  /**
   * Every date in `[from, to]` that lies inside an APPROVED period. With `t` (the locking form, for
   * attendance writers) it first takes FOR SHARE on every period overlapping the range, held until
   * `t` ends: an approval (FOR UPDATE on its period) waits for the writer to commit, and a writer
   * that comes after the approval sees APPROVED. Writers take their employee advisory locks
   * before calling this (lock order).
   */
  async lockedDates(from: string, to: string, t?: Transaction): Promise<string[]> {
    const replacements = { from, to };
    if (t) {
      await sequelize.query(
        `SELECT id FROM payroll_periods
         WHERE start_date <= CAST(:to AS date) AND end_date >= CAST(:from AS date)
         ORDER BY id FOR SHARE`,
        { replacements, type: QueryTypes.SELECT, transaction: t },
      );
    }
    const rows = await sequelize.query<{ d: string }>(
      `SELECT to_char(d, 'YYYY-MM-DD') AS d
       FROM payroll_periods p,
            generate_series(greatest(p.start_date, CAST(:from AS date)),
                            least(p.end_date, CAST(:to AS date)), interval '1 day') AS d
       WHERE p.attendance_status = 'APPROVED'
         AND p.start_date <= CAST(:to AS date) AND p.end_date >= CAST(:from AS date)
       ORDER BY d`,
      { replacements, type: QueryTypes.SELECT, ...tx(t) },
    );
    return rows.map((r) => r.d);
  },

  async get(id: string): Promise<PeriodDto | null> {
    const rows = await sequelize.query<Row>(
      `SELECT ${SELECT} FROM payroll_periods WHERE id = :id`,
      {
        replacements: { id },
        type: QueryTypes.SELECT,
      },
    );
    return rows[0] ? toDto(rows[0]) : null;
  },

  /**
   * Sets the attendance status (the caller holds the row lock): APPROVED records who and when,
   * OPEN clears them. Bumps the version.
   */
  async setAttendanceStatus(
    id: string,
    status: 'OPEN' | 'APPROVED',
    actorId: string,
    transaction: Transaction,
  ): Promise<PeriodDto> {
    const approved = status === 'APPROVED';
    const rows = await sequelize.query<Row>(
      `UPDATE payroll_periods SET attendance_status = :status,
         approved_by = ${approved ? ':actorId' : 'NULL'}, approved_at = ${approved ? 'now()' : 'NULL'},
         version = version + 1, updated_at = now(), updated_by = :actorId
       WHERE id = :id
       RETURNING ${SELECT}`,
      { replacements: { id, status, actorId }, type: QueryTypes.SELECT, transaction },
    );
    return toDto(rows[0]!);
  },
};
export type PeriodsRepository = typeof periodsRepository;
