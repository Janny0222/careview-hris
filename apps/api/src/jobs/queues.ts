import type { PgBoss, QueuePolicy } from 'pg-boss';

/** Queue names. Later phases add to this. */
export const QUEUES = {
  systemPing: 'system-ping',
  fileScan: 'file-scan',
  employeeImport: 'employee-import',
  attendanceProcess: 'attendance-process',
  dtrImport: 'dtr-import',
  attendancePeriodApprove: 'attendance-period-approve',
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
  /** Seconds a job may run before pg-boss fails it (and retries); pg-boss default 900. */
  expireInSeconds?: number;
}

export const QUEUE_OPTIONS: Record<QueueName, QueueOptions> = {
  [QUEUES.systemPing]: { policy: 'exclusive', retryLimit: 2, retryDelay: 1 },
  [QUEUES.fileScan]: { policy: 'exclusive', retryLimit: 5, retryDelay: 60, retryBackoff: true },
  // A commit of IMPORT_MAX_ROWS (50,000) rows: measured 25 ms/row for creates and 21 ms/row for
  // updates on 5,000 rows (dev machine), so ~21 min, past the 15 min default. 2 h leaves room for
  // a slower server; a validate step of 50k update rows extrapolates to ~8 min.
  [QUEUES.employeeImport]: {
    policy: 'exclusive',
    retryLimit: 2,
    retryDelay: 30,
    expireInSeconds: 2 * 60 * 60,
  },
  // F3: `stately` keeps one queued and one active job per key, so a recompute requested while
  // the same key runs is queued behind it (and sees the new data) instead of being dropped.
  // A job covers at most 50 employees x 62 days; 30 min is far above its expected run time.
  [QUEUES.attendanceProcess]: {
    policy: 'stately',
    retryLimit: 3,
    retryDelay: 15,
    expireInSeconds: 1800,
  },
  // One DTR file is at most a 31-day range; validation reads it in one pass. Commit (Task 9)
  // shares the queue: an hour is far above either step's expected run time.
  [QUEUES.dtrImport]: {
    policy: 'exclusive',
    retryLimit: 2,
    retryDelay: 30,
    expireInSeconds: 3600,
  },
  // F16: its own queue, one queued and one active job per period (singletonKey = periodId). A
  // job processes the whole period (at most 31 days) before its locked check; an hour is far
  // above its expected run time.
  [QUEUES.attendancePeriodApprove]: {
    policy: 'stately',
    retryLimit: 2,
    retryDelay: 15,
    expireInSeconds: 3600,
  },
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
