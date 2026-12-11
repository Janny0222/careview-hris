import { QueryTypes, type Sequelize, type Transaction } from 'sequelize';

export interface AuditRow {
  id: string;
  occurred_at: Date;
  actor_user_id: string | null;
  actor_ip: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  correlation_id: string;
  prev_hash: string;
  hash: string;
}

export interface AuditFilters {
  action?: string | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  actorUserId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export interface NewAuditRow {
  occurredAt: Date;
  actorUserId: string | null;
  actorIp: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  reason: string | null;
  /** JSON text or null. */
  before: string | null;
  after: string | null;
  correlationId: string;
  prevHash: string;
  hash: string;
}

// NB: queries selecting `id::text AS id` must ORDER BY audit.audit_logs.id, since a bare `id`
// resolves to the text output alias and sorts lexicographically.
const COLUMNS =
  'id::text AS id, occurred_at, actor_user_id, actor_ip, action, resource_type, resource_id, reason, before, after, correlation_id, prev_hash, hash';

export function createAuditRepository(sequelize: Sequelize) {
  return {
    /** Serializes chain writers; released when the transaction ends. */
    async lockChain(transaction: Transaction): Promise<void> {
      await sequelize.query("SELECT pg_advisory_xact_lock(hashtext('audit_chain'))", {
        transaction,
      });
    },

    async lastHash(transaction: Transaction): Promise<string | null> {
      const rows = await sequelize.query<{ hash: string }>(
        'SELECT hash FROM audit.audit_logs ORDER BY id DESC LIMIT 1',
        { transaction, type: QueryTypes.SELECT },
      );
      return rows[0]?.hash ?? null;
    },

    async insert(row: NewAuditRow, transaction: Transaction): Promise<void> {
      await sequelize.query(
        `INSERT INTO audit.audit_logs
           (occurred_at, actor_user_id, actor_ip, action, resource_type, resource_id, reason,
            before, after, correlation_id, prev_hash, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12)`,
        {
          transaction,
          bind: [
            row.occurredAt,
            row.actorUserId,
            row.actorIp,
            row.action,
            row.resourceType,
            row.resourceId,
            row.reason,
            row.before,
            row.after,
            row.correlationId,
            row.prevHash,
            row.hash,
          ],
        },
      );
    },

    /** Rows with id greater than `afterId`, in id order (keyset pagination for verification). */
    async batchAfter(afterId: string, limit: number): Promise<AuditRow[]> {
      return sequelize.query<AuditRow>(
        `SELECT ${COLUMNS} FROM audit.audit_logs WHERE id > $1::bigint ORDER BY audit.audit_logs.id LIMIT $2`,
        { bind: [afterId, limit], type: QueryTypes.SELECT },
      );
    },

    async list(
      filters: AuditFilters,
      page: number,
      pageSize: number,
    ): Promise<{ rows: AuditRow[]; total: number }> {
      const where: string[] = [];
      const bind: unknown[] = [];
      const add = (cond: string, value: unknown) => {
        bind.push(value);
        where.push(cond.replace('?', `$${bind.length}`));
      };
      if (filters.action) add('action = ?', filters.action);
      if (filters.resourceType) add('resource_type = ?', filters.resourceType);
      if (filters.resourceId) add('resource_id = ?', filters.resourceId);
      if (filters.actorUserId) add('actor_user_id = ?::uuid', filters.actorUserId);
      if (filters.from) add('occurred_at >= ?::timestamptz', filters.from);
      if (filters.to) add('occurred_at <= ?::timestamptz', filters.to);
      const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';

      const [count] = await sequelize.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit.audit_logs ${clause}`,
        { bind: bind as never, type: QueryTypes.SELECT },
      );
      const rows = await sequelize.query<AuditRow>(
        `SELECT ${COLUMNS} FROM audit.audit_logs ${clause} ORDER BY audit.audit_logs.id DESC
         LIMIT $${bind.length + 1} OFFSET $${bind.length + 2}`,
        { bind: [...bind, pageSize, (page - 1) * pageSize] as never, type: QueryTypes.SELECT },
      );
      return { rows, total: count?.n ?? 0 };
    },
  };
}
export type AuditRepository = ReturnType<typeof createAuditRepository>;
