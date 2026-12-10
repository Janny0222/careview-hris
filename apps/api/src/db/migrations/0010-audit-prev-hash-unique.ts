import type { QueryInterface } from 'sequelize';

/**
 * Each audit row must extend a different predecessor, so two rows can never share a prev_hash.
 * The advisory lock in the audit service already serializes writers; this makes a fork (two rows
 * chained to the same parent) impossible even if that lock were bypassed.
 */
export async function up({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query(
    'CREATE UNIQUE INDEX audit_logs_prev_hash_uq ON audit.audit_logs (prev_hash)',
  );
}

export async function down({ context: qi }: { context: QueryInterface }): Promise<void> {
  await qi.sequelize.query('DROP INDEX IF EXISTS audit.audit_logs_prev_hash_uq');
}
