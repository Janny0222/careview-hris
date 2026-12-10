import { describe, expect, it } from 'vitest';
import { excelSerialToIsoDate, parseDateCell } from './dates.ts';
import { escapeCell } from './escape.ts';
import { FORMULA_NO_VALUE, cellValue, normalizeText } from './text.ts';
import { parseEmployeeNoCell, parseGovId, parseMobile, parseMoney } from './values.ts';

describe('dates', () => {
  it('converts Excel serials in both epochs', () => {
    expect(excelSerialToIsoDate(45292, false)).toBe('2024-01-01');
    expect(excelSerialToIsoDate(43830, true)).toBe('2024-01-01');
    expect(excelSerialToIsoDate(45292.75, false)).toBe('2024-01-01');
    expect(excelSerialToIsoDate(1, false)).toBe('1900-01-01');
    expect(excelSerialToIsoDate(59, false)).toBe('1900-02-28');
    expect(excelSerialToIsoDate(61, false)).toBe('1900-03-01');
  });
  it('rejects the phantom leap day and out-of-range serials', () => {
    expect(excelSerialToIsoDate(60, false)).toBeNull();
    expect(excelSerialToIsoDate(0, false)).toBeNull();
    expect(excelSerialToIsoDate(-3, false)).toBeNull();
    expect(excelSerialToIsoDate(Number.NaN, false)).toBeNull();
  });
  const o = (textFormat: 'ISO' | 'MDY' | 'DMY') => ({ date1904: false, textFormat });
  it('parses text dates per the chosen format', () => {
    expect(parseDateCell('2021-03-05', o('ISO'))).toEqual({ ok: true, date: '2021-03-05' });
    expect(parseDateCell('03/05/2021', o('ISO'))).toEqual({ ok: false, code: 'AMBIGUOUS_DATE' });
    expect(parseDateCell('03/05/2021', o('MDY'))).toEqual({ ok: true, date: '2021-03-05' });
    expect(parseDateCell('03/05/2021', o('DMY'))).toEqual({ ok: true, date: '2021-05-03' });
    expect(parseDateCell('13/45/2020', o('DMY'))).toEqual({ ok: false, code: 'INVALID_DATE' });
    expect(parseDateCell('2021-02-30', o('ISO'))).toEqual({ ok: false, code: 'INVALID_DATE' });
    expect(parseDateCell('March 5', o('ISO'))).toEqual({ ok: false, code: 'INVALID_DATE' });
  });
  it('reads a Date by its UTC calendar day and a serial number', () => {
    expect(parseDateCell(new Date(Date.UTC(2024, 0, 1)), o('ISO'))).toEqual({
      ok: true,
      date: '2024-01-01',
    });
    expect(parseDateCell(45292, o('ISO'))).toEqual({ ok: true, date: '2024-01-01' });
    expect(parseDateCell(43830, { date1904: true, textFormat: 'ISO' })).toEqual({
      ok: true,
      date: '2024-01-01',
    });
  });
});

describe('employee number cells', () => {
  it('keeps text as is', () => {
    expect(parseEmployeeNoCell('0007', { padLength: 0 })).toEqual({ value: '0007' });
    expect(parseEmployeeNoCell(' ab-12 ', { padLength: 0 })).toEqual({ value: 'AB-12' });
  });
  it('restores zeros from a 0000 number format without a warning', () => {
    expect(parseEmployeeNoCell(7, { numFmt: '0000', padLength: 0 })).toEqual({ value: '0007' });
  });
  it('numeric employee number without pad setting warns', () => {
    expect(parseEmployeeNoCell(7, { padLength: 0 })).toEqual({
      value: '7',
      warning: 'NUMERIC_EMPLOYEE_NO',
    });
    expect(parseEmployeeNoCell(7, { numFmt: 'General', padLength: 0 })).toEqual({
      value: '7',
      warning: 'NUMERIC_EMPLOYEE_NO',
    });
    expect(parseEmployeeNoCell(7, { padLength: 4 })).toEqual({ value: '0007', warning: 'PADDED' });
  });
});

describe('formula injection escaping', () => {
  it.each(['=1+2', '+1', '-1', '@x', '\tx', '\rx'])('prefixes %j', (s) => {
    expect(escapeCell(s)).toBe(`'${s}`);
  });
  it('leaves ordinary values alone', () => {
    expect(escapeCell('Peña')).toBe('Peña');
    expect(escapeCell(-5)).toBe(-5);
    expect(escapeCell(null)).toBeNull();
  });
});

describe('value parsers', () => {
  it('parses money', () => {
    expect(parseMoney('₱12,000.50')).toEqual({ ok: true, value: '12000.50' });
    expect(parseMoney(25000.5)).toEqual({ ok: true, value: '25000.50' });
    expect(parseMoney(0.1 + 0.2 + 100)).toEqual({ ok: true, value: '100.30' });
    expect(parseMoney('12,000.505')).toEqual({ ok: false });
    expect(parseMoney(0)).toEqual({ ok: false });
    expect(parseMoney('-5')).toEqual({ ok: false });
    expect(parseMoney('abc')).toEqual({ ok: false });
    expect(parseMoney(null)).toEqual({ ok: false });
    expect(parseMoney('9999999999999')).toEqual({ ok: false });
  });
  it('normalizes text', () => {
    expect(normalizeText('  Jose   Peña ')).toBe('Jose Peña');
    expect(normalizeText('Peña')).toBe('Peña'.normalize('NFC'));
  });
  it('parses gov ids and mobiles', () => {
    expect(parseGovId('sss', '34-1234567-8')).toEqual({ ok: true, digits: '3412345678' });
    expect(parseGovId('sss', '34-123')).toEqual({ ok: false });
    expect(parseGovId('tin', '123 456 789')).toEqual({ ok: true, digits: '123456789' });
    expect(parseGovId('pagibig', 'ABC')).toEqual({ ok: false });
    expect(parseMobile('09171234567')).toBe('+639171234567');
    expect(parseMobile('+639171234567')).toBe('+639171234567');
    expect(parseMobile('0917 123 4567')).toBe('+639171234567');
    expect(parseMobile('12345')).toBeNull();
  });
  it('reads formula cells by cached result only', () => {
    expect(cellValue({ value: { formula: '1+2' } })).toBe(FORMULA_NO_VALUE);
    expect(cellValue({ value: { formula: '1+2', result: 3 } })).toBe(3);
    expect(cellValue({ value: { richText: [{ text: 'a' }, { text: 'b' }] } })).toBe('ab');
    expect(cellValue({ value: { error: '#N/A' } })).toBe(FORMULA_NO_VALUE);
    expect(cellValue({ value: null })).toBeNull();
  });
});
