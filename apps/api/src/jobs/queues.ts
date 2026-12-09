import type { PgBoss, QueuePolicy } from 'pg-boss';

/** Queue names. Later phases add to this. */
export const QUEUES = { systemPing: 'system-ping' } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

/**
 * `exclusive` allows one job per singletonKey across created, retry and active, so a second
 * "click" while a job is queued or running is rejected and `enqueue` returns the existing id.
 * (`singleton` only limits active jobs and lets any number queue up.)
 */
export const QUEUE_POLICIES: Record<QueueName, QueuePolicy> = {
  [QUEUES.systemPing]: 'exclusive',
};

/** Idempotent: creates each queue with its policy when missing. */
export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const name of Object.values(QUEUES)) {
    await boss.createQueue(name, { policy: QUEUE_POLICIES[name] });
  }
}
