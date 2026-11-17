import { describe, expect, it } from 'vitest';
import { percentile, ratioKey, splitMultiplier } from './overview';

describe('percentile', () => {
  it('interpolates linearly between sorted values', () => {
    expect(percentile([1, 2, 3, 4, 5], 50)).toBe(3);
    expect(percentile([10, 20], 80)).toBeCloseTo(18, 10);
    expect(percentile([7], 20)).toBe(7);
  });

  it('is null for no values', () => {
    expect(percentile([], 50)).toBeNull();
  });

  it('does not depend on the input order', () => {
    expect(percentile([5, 1, 4, 2, 3], 50)).toBe(3);
    expect(percentile([20, 10], 80)).toBeCloseTo(18, 10);
  });

  it('does not sort the caller’s array', () => {
    const values = [3, 1, 2];
    percentile(values, 50);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe('splitMultiplier', () => {
  it('splits the contract multiplier prefixes', () => {
    expect(splitMultiplier('1000PEPE')).toEqual({ asset: 'PEPE', multiplier: 1000 });
    expect(splitMultiplier('1MBABYDOGE')).toEqual({ asset: 'BABYDOGE', multiplier: 1e6 });
    expect(splitMultiplier('1000000MOG')).toEqual({ asset: 'MOG', multiplier: 1e6 });
    expect(splitMultiplier('BTC')).toEqual({ asset: 'BTC', multiplier: 1 });
  });

  it('keeps a name that only starts with a digit', () => {
    expect(splitMultiplier('1INCH')).toEqual({ asset: '1INCH', multiplier: 1 });
  });
});

describe('ratioKey', () => {
  it('joins kind and period', () => {
    expect(ratioKey('longShort', '5m')).toBe('longShort:5m');
  });
});
