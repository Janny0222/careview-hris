import type { QueryInterface } from 'sequelize';

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  // The default marks existing and directly inserted users as activated. POST /users sets NULL
  // explicitly; /auth/activate sets it. Unactivated Super Admins do not count toward the minimum.
  await qi.sequelize.query(
    'ALTER TABLE users ADD COLUMN activated_at timestamptz NULL DEFAULT now()',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('ALTER TABLE users DROP COLUMN IF EXISTS activated_at');
}
