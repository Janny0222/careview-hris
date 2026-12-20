import type { Rounding } from './types.ts';

/** Apply a policy rounding rule to a minute count. Never returns a negative number. */
export function applyRounding(minutes: number, rounding: Rounding): number {
  const m = Math.max(0, minutes);
  // A non-positive block cannot round anything: treat it as EXACT.
  if (rounding.mode === 'EXACT' || !(rounding.minutes > 0)) return m;
  const block = rounding.minutes;
  return rounding.direction === 'UP' ? Math.ceil(m / block) * block : Math.floor(m / block) * block;
}
