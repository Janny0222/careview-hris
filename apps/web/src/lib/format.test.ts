import { describe, expect, it } from 'vitest';
import { formatDate, formatManilaDate } from './format';

describe('formatManilaDate', () => {
  it('shows the Manila calendar date of an instant, not the UTC date', () => {
    // 23:30 UTC on Dec 9 is 07:30 on Dec 10 in Manila (UTC+8).
    expect(formatManilaDate('2026-12-09T23:30:00.000Z')).toBe(formatDate('2026-12-10'));
    // The day turns at 16:00 UTC.
    expect(formatManilaDate('2026-12-09T16:00:00Z')).toBe(formatDate('2026-12-10'));
    expect(formatManilaDate('2026-12-09T15:59:59Z')).toBe(formatDate('2026-12-09'));
  });
});
