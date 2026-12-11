import { createHash } from 'node:crypto';
import type { AuditAction } from '@careview/shared';
import type { Sequelize, Transaction } from 'sequelize';
import { sequelize as defaultSequelize } from '../../db/sequelize.ts';
import { createAuditRepository, type AuditRepository, type AuditRow } from './audit.repository.ts';
import { canonicalJson } from './canonical-json.ts';
import { redact } from './redact.ts';

export interface AuditEntry {
  action: AuditAction;
  resourceType: string;
  resourceId?: string;
  reason?: string;
  before?: unknown;
  after?: unknown;
  actorUserId?: string | null;
  actorIp?: string;
  correlationId: string;
}

export type ChainVerification = { ok: true; count: number } | { ok: false; brokenAtId: string };

export const GENESIS_HASH = '0'.repeat(64);
const VERIFY_BATCH = 1000;

interface HashInput {
  occurredAt: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  correlationId: string;
}

function computeHash(prevHash: string, i: HashInput): string {
  const payload = canonicalJson({
    occurred_at: i.occurredAt,
    actor_user_id: i.actorUserId,
    action: i.action,
    resource_type: i.resourceType,
    resource_id: i.resourceId,
    reason: i.reason,
    before: i.before,
    after: i.after,
    correlation_id: i.correlationId,
  });
  return createHash('sha256')
    .update(prevHash + payload)
    .digest('hex');
}

/** Redacts, then normalizes through JSON so the hashed value equals what jsonb returns. */
function normalizeJson(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  return JSON.parse(JSON.stringify(redact(value))) as unknown;
}

export function createAuditService(
  db: Sequelize,
  repo: AuditRepository = createAuditRepository(db),
) {
  async function write(entry: AuditEntry, transaction: Transaction): Promise<void> {
    // Date has ms precision, so the ISO string we hash survives the timestamptz round trip.
    const occurredAt = new Date();
    const before = normalizeJson(entry.before);
    const after = normalizeJson(entry.after);
    const actorUserId = entry.actorUserId ?? null;
    const resourceId = entry.resourceId ?? null;
    const reason = entry.reason ?? null;

    await repo.lockChain(transaction);
    const prevHash = (await repo.lastHash(transaction)) ?? GENESIS_HASH;
    const hash = computeHash(prevHash, {
      occurredAt: occurredAt.toISOString(),
      actorUserId,
      action: entry.action,
      resourceType: entry.resourceType,
      resourceId,
      reason,
      before,
      after,
      correlationId: entry.correlationId,
    });
    await repo.insert(
      {
        occurredAt,
        actorUserId,
        actorIp: entry.actorIp ?? null,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId,
        reason,
        before: before === null ? null : JSON.stringify(before),
        after: after === null ? null : JSON.stringify(after),
        correlationId: entry.correlationId,
        prevHash,
        hash,
      },
      transaction,
    );
  }

  return {
    /**
     * Appends an entry to the hash chain. With no transaction it opens its own; each call then
     * holds one pooled connection while waiting on the advisory lock (the holder needs no second
     * connection, so a bounded pool cannot deadlock).
     */
    async record(entry: AuditEntry, opts: { transaction?: Transaction } = {}): Promise<void> {
      if (opts.transaction) {
        await write(entry, opts.transaction);
        return;
      }
      await db.transaction((t) => write(entry, t));
    },

    async verifyChain(): Promise<ChainVerification> {
      let prev = GENESIS_HASH;
      let lastId = '0';
      let count = 0;
      for (;;) {
        const rows: AuditRow[] = await repo.batchAfter(lastId, VERIFY_BATCH);
        if (rows.length === 0) return { ok: true, count };
        for (const row of rows) {
          const expected = computeHash(prev, {
            occurredAt: row.occurred_at.toISOString(),
            actorUserId: row.actor_user_id,
            action: row.action,
            resourceType: row.resource_type,
            resourceId: row.resource_id,
            reason: row.reason,
            before: row.before ?? null,
            after: row.after ?? null,
            correlationId: row.correlation_id,
          });
          if (row.prev_hash !== prev || row.hash !== expected) {
            return { ok: false, brokenAtId: row.id };
          }
          prev = row.hash;
          lastId = row.id;
          count += 1;
        }
      }
    },

    list: repo.list,
  };
}
export type AuditService = ReturnType<typeof createAuditService>;

export const auditService: AuditService = createAuditService(defaultSequelize);
