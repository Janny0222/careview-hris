import type { QueryInterface } from 'sequelize';

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('CREATE EXTENSION IF NOT EXISTS citext');
  await sql('CREATE SCHEMA IF NOT EXISTS audit');
  await sql('CREATE SCHEMA IF NOT EXISTS pgboss');

  // Tables/sequences the migrator creates later in public are usable by the app role.
  await sql(
    'ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO careview_app',
  );
  await sql(
    'ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO careview_app',
  );

  await sql('GRANT USAGE ON SCHEMA audit TO careview_app');
  // pg-boss manages its own tables, so the app role owns the whole schema's privileges.
  await sql('GRANT ALL ON SCHEMA pgboss TO careview_app');
  await sql(
    'ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA pgboss GRANT ALL ON TABLES TO careview_app',
  );
  await sql(
    'ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA pgboss GRANT ALL ON SEQUENCES TO careview_app',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA pgboss REVOKE ALL ON SEQUENCES FROM careview_app');
  await sql('ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA pgboss REVOKE ALL ON TABLES FROM careview_app');
  await sql('ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA public REVOKE USAGE, SELECT ON SEQUENCES FROM careview_app');
  await sql('ALTER DEFAULT PRIVILEGES FOR ROLE careview_migrator IN SCHEMA public REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM careview_app');
  await sql('DROP SCHEMA IF EXISTS pgboss CASCADE');
  await sql('DROP SCHEMA IF EXISTS audit CASCADE');
  await sql('DROP EXTENSION IF EXISTS citext');
}
