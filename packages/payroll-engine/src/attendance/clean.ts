import { toSecond } from './time.ts';
import type { AttendanceLog, AttendancePolicy, IgnoredLog } from './types.ts';

export interface CleanResult {
  kept: AttendanceLog[];
  ignored: IgnoredLog[];
}

/**
 * Drop voided logs and duplicate scans. A log is a duplicate when it has the same type (or both
 * are untyped) as the log kept immediately before it and lies within `duplicateScanSeconds`
 * of it: the first scan of a burst is kept. Both outputs are time-ordered.
 */
export function cleanLogs(
  logs: AttendanceLog[],
  voidedLogIds: readonly string[],
  policy: AttendancePolicy,
): CleanResult {
  const voided = new Set(voidedLogIds);
  const ordered = logs
    .map((log) => ({ log, t: toSecond(log.at) }))
    .sort((a, b) => a.t - b.t || a.log.id.localeCompare(b.log.id));

  const kept: AttendanceLog[] = [];
  const ignored: IgnoredLog[] = [];
  let lastKept: { log: AttendanceLog; t: number } | null = null;

  for (const entry of ordered) {
    if (voided.has(entry.log.id)) {
      ignored.push({ logId: entry.log.id, reason: 'VOIDED' });
      continue;
    }
    if (
      lastKept !== null &&
      lastKept.log.type === entry.log.type &&
      entry.t - lastKept.t <= policy.duplicateScanSeconds
    ) {
      ignored.push({ logId: entry.log.id, reason: 'DUPLICATE_SCAN' });
      continue;
    }
    kept.push(entry.log);
    lastKept = entry;
  }
  return { kept, ignored };
}
