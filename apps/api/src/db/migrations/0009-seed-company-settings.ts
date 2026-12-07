import type { QueryInterface } from 'sequelize';

/** Defaults seeded into system_settings. Synthetic: no real company, form code or person. */
const DEFAULT_SETTINGS: Record<string, string> = {
  'app.timezone': 'Asia/Manila',
  'app.currency': 'PHP',
  'payslip.certifierName': '',
  'payslip.certifierTitle': '',
  'payslip.acknowledgementText':
    'I acknowledge receipt of the amount stated above as full payment for the period indicated.',
  'payslip.formCode': '',
};
const PLACEHOLDER_NAME = 'Company name not set';

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = qi.sequelize;
  await sql.query(
    `INSERT INTO companies (legal_name) SELECT :name WHERE NOT EXISTS (SELECT 1 FROM companies)`,
    { replacements: { name: PLACEHOLDER_NAME } },
  );
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    await sql.query(
      `INSERT INTO system_settings (key, value) VALUES (:key, CAST(:value AS jsonb))
       ON CONFLICT DO NOTHING`,
      { replacements: { key, value: JSON.stringify(value) } },
    );
  }
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = qi.sequelize;
  await sql.query('DELETE FROM system_settings WHERE key IN (:keys)', {
    replacements: { keys: Object.keys(DEFAULT_SETTINGS) },
  });
  await sql.query('DELETE FROM companies WHERE legal_name = :name AND version = 1', {
    replacements: { name: PLACEHOLDER_NAME },
  });
}
