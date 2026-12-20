import { describe, expect, it } from 'vitest';
import { parseDateTimeCell, parseTimeCell } from './datetime.ts';

const iso = { format: 'ISO', date1904: false } as const;

describe('parseDateTimeCell', () => {
  it('excel datetime serial is Manila local', () => {
    // 2026-12-01 is serial 46357; 07:58 is 478/1440 of a day.
    const serial = 46357 + (7 * 60 + 58) / 1440;
    expect(parseDateTimeCell(serial, iso)).toEqual({ ok: true, value: '2026-12-01T07:58:00' });
    // ExcelJS gives a Date holding the wall clock as UTC; it must not be shifted by 8 hours.
    expect(parseDateTimeCell(new Date(Date.UTC(2026, 11, 1, 7, 58)), iso)).toEqual({
      ok: true,
      value: '2026-12-01T07:58:00',
    });
    expect(parseDateTimeCell(new Date(Date.UTC(2026, 11, 1, 23, 59, 30)), iso)).toEqual({
      ok: true,
      value: '2026-12-01T23:59:30',
    });
  });

  it('absorbs floating point noise in a serial to the nearest second', () => {
    const serial = 46357 + (17 * 3600 + 5 * 60) / 86400 - 1e-9;
    expect(parseDateTimeCell(serial, iso)).toEqual({ ok: true, value: '2026-12-01T17:05:00' });
  });

  it('rolls a serial that rounds up to midnight into the next day', () => {
    const serial = 46357 + 1 - 1e-9;
    expect(parseDateTimeCell(serial, iso)).toEqual({ ok: true, value: '2026-12-02T00:00:00' });
  });

  it('respects the 1904 date system', () => {
    const serial = 46357 - 1462 + 0.5;
    expect(parseDateTimeCell(serial, { format: 'ISO', date1904: true })).toEqual({
      ok: true,
      value: '2026-12-01T12:00:00',
    });
  });

  it('accepts ISO text with a space or T, with or without seconds', () => {
    expect(parseDateTimeCell('2026-12-01 07:58', iso)).toEqual({
      ok: true,
      value: '2026-12-01T07:58:00',
    });
    expect(parseDateTimeCell('2026-12-01T07:58:09', iso)).toEqual({
      ok: true,
      value: '2026-12-01T07:58:09',
    });
  });

  it('text datetime needs explicit format', () => {
    expect(parseDateTimeCell('01/02/2026 08:00', iso)).toEqual({
      ok: false,
      code: 'AMBIGUOUS_DATE',
    });
    expect(parseDateTimeCell('01/02/2026 08:00', { format: 'MDY', date1904: false })).toEqual({
      ok: true,
      value: '2026-01-02T08:00:00',
    });
    expect(parseDateTimeCell('01/02/2026 08:00', { format: 'DMY', date1904: false })).toEqual({
      ok: true,
      value: '2026-02-01T08:00:00',
    });
  });

  it('takes AM/PM text times', () => {
    expect(parseDateTimeCell('12/01/2026 5:05 PM', { format: 'MDY', date1904: false })).toEqual({
      ok: true,
      value: '2026-12-01T17:05:00',
    });
  });

  it('rejects what is not a datetime', () => {
    for (const bad of [
      '',
      'abc',
      '2026-12-01',
      '2026-13-01 08:00',
      '2026-02-30 08:00',
      '2026-12-01 24:00',
      '2026-12-01 08:60',
      '13/45/2026 08:00',
      null,
      true,
      NaN,
      -5,
    ]) {
      const r = parseDateTimeCell(bad as never, { format: 'MDY', date1904: false });
      expect(r, String(bad)).toEqual({ ok: false, code: 'INVALID_DATETIME' });
    }
  });
});

describe('parseTimeCell', () => {
  it('reads HH:mm, H:mm and HH:mm:ss text', () => {
    expect(parseTimeCell('07:58')).toEqual({ ok: true, minutes: 478 });
    expect(parseTimeCell('7:58')).toEqual({ ok: true, minutes: 478 });
    expect(parseTimeCell('17:05:30')).toEqual({ ok: true, minutes: 1025 });
    expect(parseTimeCell(' 00:00 ')).toEqual({ ok: true, minutes: 0 });
  });

  it('reads AM/PM times', () => {
    expect(parseTimeCell('5:05 PM')).toEqual({ ok: true, minutes: 1025 });
    expect(parseTimeCell('12:00 AM')).toEqual({ ok: true, minutes: 0 });
    expect(parseTimeCell('12:30 pm')).toEqual({ ok: true, minutes: 750 });
    expect(parseTimeCell('7:58:10AM')).toEqual({ ok: true, minutes: 478 });
    expect(parseTimeCell('13:00 PM')).toEqual({ ok: false });
    expect(parseTimeCell('0:30 AM')).toEqual({ ok: false });
  });

  it('reads Excel time fractions and Date cells', () => {
    expect(parseTimeCell(478 / 1440)).toEqual({ ok: true, minutes: 478 });
    expect(parseTimeCell(0.7083333333)).toEqual({ ok: true, minutes: 1020 });
    expect(parseTimeCell(46357 + 478 / 1440)).toEqual({ ok: true, minutes: 478 });
    expect(parseTimeCell(new Date(Date.UTC(1899, 11, 30, 17, 0)))).toEqual({
      ok: true,
      minutes: 1020,
    });
  });

  it('rejects junk', () => {
    for (const bad of ['', '24:00', '8', '08:60', 'noon', '8:5', null, true, -0.1, NaN]) {
      expect(parseTimeCell(bad as never), String(bad)).toEqual({ ok: false });
    }
  });
});
