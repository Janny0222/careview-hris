import { describe, expect, it } from 'vitest';
import { money, toMoneyString } from './money.ts';

describe('money', () => {
  it('avoids float error', () => {
    expect(toMoneyString(money('0.1').plus('0.2'))).toBe('0.30');
  });
  it('rounds half up', () => {
    expect(toMoneyString(money('24770.115'))).toBe('24770.12');
  });
  it('rounds negatives half away from zero', () => {
    expect(toMoneyString(money('-129.315'))).toBe('-129.32');
  });
});
