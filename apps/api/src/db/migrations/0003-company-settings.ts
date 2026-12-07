import type { QueryInterface } from 'sequelize';

const AUDIT_COLS = `
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NULL,
  updated_by uuid NULL`;

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql(`CREATE TABLE companies (
    id uuid PRIMARY KEY DEFAULT uuidv7(),
    legal_name text NOT NULL,
    trade_name text NULL,
    address text NULL,
    tin_enc bytea NULL,
    sss_employer_no text NULL,
    philhealth_employer_no text NULL,
    pagibig_employer_no text NULL,
    rdo_code text NULL,
    logo_file_id uuid NULL,
    version integer NOT NULL DEFAULT 1,${AUDIT_COLS}
  )`);
  await sql(`CREATE TABLE system_settings (
    key text PRIMARY KEY,
    value jsonb NOT NULL,
    version integer NOT NULL DEFAULT 1,${AUDIT_COLS}
  )`);
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP TABLE IF EXISTS system_settings');
  await sql('DROP TABLE IF EXISTS companies');
}
