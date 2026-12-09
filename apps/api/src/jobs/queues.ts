import type { PgBoss, QueuePolicy } from 'pg-boss';

/** Queue names. Later phases add to this. */
export const QUEUES = {
  systemPing: 'system-ping',
  fileScan: 'file-scan',
  employeeImport: 'employee-import',
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export interface QueueOptions {
  /**
   * `exclusive` allows one job per singletonKey across created, retry and active, so a second
   * "click" while a job is queued or running is rejected and `enqueue` returns the existing id.
   * (`singleton` only limits active jobs and lets any number queue up.)
   */
  policy: QueuePolicy;
  retryLimit: number;
  /** Seconds between attempts. */
  retryDelay: number;
  retryBackoff?: boolean;
}

export const QUEUE_OPTIONS: Record<QueueName, QueueOptions> = {
  [QUEUES.systemPing]: { policy: 'exclusive', retryLimit: 2, retryDelay: 1 },
  [QUEUES.fileScan]: { policy: 'exclusive', retryLimit: 5, retryDelay: 60, retryBackoff: true },
  [QUEUES.employeeImport]: { policy: 'exclusive', retryLimit: 2, retryDelay: 30 },
};

/**
 * Idempotent: creates each missing queue, and updates the retry settings of existing ones (a
 * queue's policy cannot change after creation).
 */
export async function ensureQueues(boss: PgBoss): Promise<void> {
  for (const name of Object.values(QUEUES)) {
    const { policy, ...retry } = QUEUE_OPTIONS[name];
    if (await boss.getQueue(name)) await boss.updateQueue(name, retry);
    else await boss.createQueue(name, { policy, ...retry });
  }
}
