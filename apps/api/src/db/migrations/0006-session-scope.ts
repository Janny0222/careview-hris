import type { QueryInterface } from 'sequelize';

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // MFA_ENROLL sessions may only reach the routes that opt in (MFA enrollment, /me, logout).
  await qi.sequelize.query(
    "ALTER TABLE sessions ADD COLUMN scope text NOT NULL DEFAULT 'FULL' CHECK (scope IN ('FULL','MFA_ENROLL'))",
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('ALTER TABLE sessions DROP COLUMN IF EXISTS scope');
}
