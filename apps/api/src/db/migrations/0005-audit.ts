import type { QueryInterface } from 'sequelize';

export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql(`CREATE TABLE audit.audit_logs (
    id bigserial PRIMARY KEY,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    actor_user_id uuid NULL,
    actor_ip text NULL,
    action text NOT NULL,
    resource_type text NOT NULL,
    resource_id text NULL,
    reason text NULL,
    before jsonb NULL,
    after jsonb NULL,
    correlation_id text NOT NULL,
    prev_hash char(64) NOT NULL,
    hash char(64) NOT NULL
  )`);
  await sql('CREATE INDEX audit_logs_occurred_at_idx ON audit.audit_logs (occurred_at)');
  await sql('CREATE INDEX audit_logs_resource_idx ON audit.audit_logs (resource_type, resource_id)');
  await sql('CREATE INDEX audit_logs_actor_idx ON audit.audit_logs (actor_user_id)');

  // Row-level trigger: blocks UPDATE/DELETE for everyone, including the owner. TRUNCATE is not
  // covered by row triggers; it stays with the owner only (revoked from the app role below).
  await sql(`CREATE FUNCTION audit.reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'audit.audit_logs is append-only (% blocked)', TG_OP;
    END;
    $$`);
  await sql(`CREATE TRIGGER audit_logs_append_only
    BEFORE UPDATE OR DELETE ON audit.audit_logs
    FOR EACH ROW EXECUTE FUNCTION audit.reject_mutation()`);

  await sql('REVOKE ALL ON audit.audit_logs FROM careview_app');
  await sql('GRANT INSERT, SELECT ON audit.audit_logs TO careview_app');
  await sql('GRANT USAGE ON SEQUENCE audit.audit_logs_id_seq TO careview_app');
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  const sql = (s: string) => qi.sequelize.query(s);
  await sql('DROP TABLE IF EXISTS audit.audit_logs');
  await sql('DROP FUNCTION IF EXISTS audit.reject_mutation()');
}
