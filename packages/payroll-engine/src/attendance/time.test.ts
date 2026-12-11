import { describe, expect, it } from 'vitest';
import {
  addDays,
  fromMinute,
  instantToManila,
  isoWeekday,
  manilaToInstant,
  timeToMinutes,
  toMinute,
  toSecond,
} from './time.ts';

describe('manila time model', () => {
  it('converts a UTC instant to Manila wall time', () => {
    expect(instantToManila('2026-12-01T00:30:00Z')).toBe('2026-12-01T08:30:00');
    expect(instantToManila('2026-12-01T20:00:00Z')).toBe('2026-12-02T04:00:00');
    expect(instantToManila('2026-12-01T08:30:00+08:00')).toBe('2026-12-01T08:30:00');
  });

  it('refuses an instant without an offset (host timezone would leak in)', () => {
    expect(() => instantToManila('2026-12-01T00:30:00')).toThrow();
    expect(() => instantToManila('2026-12-01')).toThrow();
  });

  it('round-trips minutes and instants', () => {
    const ldt = '2026-12-01T08:30:00';
    expect(fromMinute(toMinute(ldt))).toBe(ldt);
    expect(manilaToInstant(ldt)).toBe('2026-12-01T08:30:00+08:00');
    expect(instantToManila(manilaToInstant(ldt))).toBe(ldt);
  });

  it('counts minutes and seconds on wall time', () => {
    expect(toMinute('1970-01-01T00:00:00')).toBe(0);
    expect(toMinute('2026-12-01T17:00:00') - toMinute('2026-12-01T08:00:00')).toBe(540);
    expect(toMinute('2026-12-02T07:00:00') - toMinute('2026-12-01T22:00:00')).toBe(540);
    expect(toSecond('2026-12-01T00:00:40') - toSecond('2026-12-01T00:00:00')).toBe(40);
  });

  it('adds days across month and year ends and finds the ISO weekday', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(isoWeekday('2026-12-01')).toBe(2);
    expect(isoWeekday('2026-12-06')).toBe(7);
    expect(isoWeekday('2026-12-07')).toBe(1);
  });

  it('parses times of day and rejects garbage', () => {
    expect(timeToMinutes('22:30')).toBe(1350);
    expect(() => timeToMinutes('24:00')).toThrow();
    expect(() => toMinute('2026-02-30T00:00:00')).toThrow();
  });
});
