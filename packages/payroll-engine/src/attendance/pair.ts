import { toSecond } from './time.ts';
import type { AttendanceLog, LogPair } from './types.ts';

export interface PairResult {
  /** Empty whenever `problem` is set: a day with a pairing problem has no usable pairs. */
  pairs: LogPair[];
  problem: null | 'INCOMPLETE' | 'SEQUENCE_ERROR';
  /** True when types were inferred (every log untyped); never set when pairing fails. */
  inferred: boolean;
}

const fail = (problem: 'INCOMPLETE' | 'SEQUENCE_ERROR'): PairResult => ({
  pairs: [],
  problem,
  inferred: false,
});

/**
 * Pair cleaned, attributed logs. Typed logs pair IN -> next OUT. If every log is untyped the
 * types alternate starting with IN. Mixed typed/untyped, an odd count or a trailing IN is
 * `INCOMPLETE`; an OUT with no open IN or an IN while one is open is `SEQUENCE_ERROR`
 * (reported at the first offence, ahead of a missing OUT).
 */
export function pairLogs(kept: AttendanceLog[]): PairResult {
  if (kept.length === 0) return { pairs: [], problem: null, inferred: false };

  const ordered = kept
    .map((log) => ({ log, t: toSecond(log.at) }))
    .sort((a, b) => a.t - b.t || a.log.id.localeCompare(b.log.id))
    .map((e) => e.log);

  const untyped = ordered.filter((l) => l.type === null).length;
  if (untyped > 0 && untyped < ordered.length) return fail('INCOMPLETE');

  if (untyped === ordered.length) {
    if (ordered.length % 2 !== 0) return fail('INCOMPLETE');
    const pairs: LogPair[] = [];
    for (let i = 0; i < ordered.length; i += 2) {
      pairs.push({ in: ordered[i]!.at, out: ordered[i + 1]!.at, inferred: true });
    }
    return { pairs, problem: null, inferred: true };
  }

  const pairs: LogPair[] = [];
  let open: AttendanceLog | null = null;
  for (const log of ordered) {
    if (log.type === 'IN') {
      if (open !== null) return fail('SEQUENCE_ERROR');
      open = log;
    } else {
      if (open === null) return fail('SEQUENCE_ERROR');
      pairs.push({ in: open.at, out: log.at, inferred: false });
      open = null;
    }
  }
  if (open !== null) return fail('INCOMPLETE');
  return { pairs, problem: null, inferred: false };
}
