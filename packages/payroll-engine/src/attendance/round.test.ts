import { describe, expect, it } from 'vitest';
import { applyRounding } from './round.ts';

describe('applyRounding', () => {
  it('EXACT leaves minutes alone', () => {
    expect(applyRounding(17, { mode: 'EXACT' })).toBe(17);
  });

  it('BLOCK UP rounds to the next block', () => {
    expect(applyRounding(1, { mode: 'BLOCK', minutes: 15, direction: 'UP' })).toBe(15);
    expect(applyRounding(15, { mode: 'BLOCK', minutes: 15, direction: 'UP' })).toBe(15);
    expect(applyRounding(16, { mode: 'BLOCK', minutes: 15, direction: 'UP' })).toBe(30);
    expect(applyRounding(0, { mode: 'BLOCK', minutes: 15, direction: 'UP' })).toBe(0);
  });

  it('BLOCK DOWN rounds to the previous block', () => {
    expect(applyRounding(14, { mode: 'BLOCK', minutes: 15, direction: 'DOWN' })).toBe(0);
    expect(applyRounding(29, { mode: 'BLOCK', minutes: 15, direction: 'DOWN' })).toBe(15);
    expect(applyRounding(30, { mode: 'BLOCK', minutes: 30, direction: 'DOWN' })).toBe(30);
  });

  it('never returns a negative number', () => {
    expect(applyRounding(-5, { mode: 'BLOCK', minutes: 5, direction: 'DOWN' })).toBe(0);
    expect(applyRounding(-5, { mode: 'EXACT' })).toBe(0);
  });
});
