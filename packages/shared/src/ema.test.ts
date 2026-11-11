import { describe, expect, it } from 'vitest';
import { ema } from './ema';

describe('ema', () => {
  it('seeds with the simple average and is null before that', () => {
    expect(ema([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([null, null, 2, 3, 4, 5, 6]);
  });

  it('matches hand-computed values', () => {
    const out = ema([10, 11, 12, 13, 14, 15, 14, 13, 12, 11], 5);
    expect(out.slice(0, 4)).toEqual([null, null, null, null]);
    const expected = [12, 13, 13.333333333333334, 13.222222222222223, 12.814814814814815, 12.209876543209877];
    expected.forEach((value, i) => expect(out[i + 4]).toBeCloseTo(value, 9));
  });

  it('returns all nulls when there are fewer values than the period', () => {
    expect(ema([1, 2], 5)).toEqual([null, null]);
    expect(ema([], 5)).toEqual([]);
  });
});
