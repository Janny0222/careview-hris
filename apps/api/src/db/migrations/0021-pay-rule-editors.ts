import type { QueryInterface } from 'sequelize';

/**
 * Maker-checker for holiday pay rules: every user who created or edited a draft is recorded, and
 * none of them may activate it. The seeded draft starts with no editors.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query(
    `ALTER TABLE holiday_pay_rules ADD COLUMN editor_ids uuid[] NOT NULL DEFAULT '{}'`,
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('ALTER TABLE holiday_pay_rules DROP COLUMN IF EXISTS editor_ids');
}
