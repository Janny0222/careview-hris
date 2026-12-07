import { QueryTypes, type Transaction } from 'sequelize';
import { sequelize } from '../../db/sequelize.ts';

export interface CompanyRow {
  id: string;
  legal_name: string;
  trade_name: string | null;
  address: string | null;
  tin_enc: Buffer | null;
  sss_employer_no: string | null;
  philhealth_employer_no: string | null;
  pagibig_employer_no: string | null;
  rdo_code: string | null;
  version: number;
}

export interface SettingRow {
  key: string;
  value: unknown;
  version: number;
}

/** Columns a company update may set. Values are bound as replacements, never interpolated. */
export type CompanyChanges = Partial<{
  legal_name: string;
  trade_name: string | null;
  address: string | null;
  tin_enc: Buffer | null;
  sss_employer_no: string | null;
  philhealth_employer_no: string | null;
  pagibig_employer_no: string | null;
  rdo_code: string | null;
}>;

const COMPANY_COLS =
  'id, legal_name, trade_name, address, tin_enc, sss_employer_no, philhealth_employer_no, pagibig_employer_no, rdo_code, version';

const tx = (transaction?: Transaction) => (transaction ? { transaction } : {});

export const settingsRepository = {
  /** The single company row. `lock` holds it until the transaction ends. */
  async getCompany(transaction?: Transaction, lock = false): Promise<CompanyRow | null> {
    const rows = await sequelize.query<CompanyRow>(
      `SELECT ${COMPANY_COLS} FROM companies ORDER BY created_at, id LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
      { type: QueryTypes.SELECT, ...tx(transaction) },
    );
    return rows[0] ?? null;
  },

  /** Conditional update: null when the stored version is not `version`. */
  async updateCompany(
    id: string,
    version: number,
    changes: CompanyChanges,
    updatedBy: string,
    transaction: Transaction,
  ): Promise<CompanyRow | null> {
    const entries = Object.entries(changes);
    const sets = entries.map(([col], i) => `${col} = :v${i}`);
    const replacements: Record<string, unknown> = { id, version, updatedBy };
    entries.forEach(([, v], i) => (replacements[`v${i}`] = v));
    const rows = await sequelize.query<CompanyRow>(
      `UPDATE companies SET ${[...sets, 'version = version + 1', 'updated_by = :updatedBy', 'updated_at = now()'].join(', ')}
       WHERE id = :id AND version = :version RETURNING ${COMPANY_COLS}`,
      { replacements, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ?? null;
  },

  async listSettings(): Promise<SettingRow[]> {
    return sequelize.query<SettingRow>(
      'SELECT key, value, version FROM system_settings ORDER BY key COLLATE "C"',
      { type: QueryTypes.SELECT },
    );
  },

  async getSetting(key: string, transaction: Transaction): Promise<SettingRow | null> {
    const rows = await sequelize.query<SettingRow>(
      'SELECT key, value, version FROM system_settings WHERE key = :key FOR UPDATE',
      { replacements: { key }, type: QueryTypes.SELECT, transaction },
    );
    return rows[0] ?? null;
  },

  /** Conditional update: null when the stored version is not `version`. */
  async updateSetting(
    key: string,
    version: number,
    value: unknown,
    updatedBy: string,
    transaction: Transaction,
  ): Promise<SettingRow | null> {
    const rows = await sequelize.query<SettingRow>(
      `UPDATE system_settings SET value = CAST(:value AS jsonb), version = version + 1,
         updated_by = :updatedBy, updated_at = now()
       WHERE key = :key AND version = :version RETURNING key, value, version`,
      {
        replacements: { key, version, value: JSON.stringify(value), updatedBy },
        type: QueryTypes.SELECT,
        transaction,
      },
    );
    return rows[0] ?? null;
  },
};
export type SettingsRepository = typeof settingsRepository;
