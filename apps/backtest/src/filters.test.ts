import type { Candle } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUCKETS, bucket, btcRegime, dayOpenDistPct, oiChangePct } from './filters';

const H4 = 4 * 3600;
const candles = (closes: number[]): Candle[] => closes.map((c, i) => ({ t: i * H4, o: c, h: c, l: c, c, v: 1 }));
const rising = (n: number) => Array.from({ length: n }, (_, i) => 100 + i);

describe('btcRegime', () => {
  it('flat when BTC moved less than 1 % in 24h, whatever the EMA', () => {
    expect(btcRegime(candles(rising(60)), 0.5)).toBe('flat');
    expect(btcRegime(candles(rising(60)), -0.99)).toBe('flat');
  });

  it('up when the last closed 4h close is above its EMA 50, down below', () => {
    expect(btcRegime(candles(rising(60)), 3)).toBe('up');
    expect(btcRegime(candles(rising(60).reverse()), -3)).toBe('down');
  });

  it('the forming bar does not count', () => {
    expect(btcRegime(candles([...rising(60), 1]), 3)).toBe('up');
  });

  it('n/a with fewer than 50 closed bars or no 24h change', () => {
    expect(btcRegime(candles(rising(50)), 3)).toBe('n/a');
    expect(btcRegime(null, 3)).toBe('n/a');
    expect(btcRegime(candles(rising(60)), null)).toBe('n/a');
  });
});

describe('bucket', () => {
  it('labels ranges; a value on an edge goes up; null is n/a', () => {
    expect(bucket([-5, 5], -7)).toBe('< -5');
    expect(bucket([-5, 5], -5)).toBe('-5 … 5');
    expect(bucket([-5, 5], 5)).toBe('≥ 5');
    expect(bucket([5, 15, 30], 20)).toBe('15 … 30');
    expect(bucket(DEFAULT_BUCKETS.taker, null)).toBe('n/a');
  });
});

describe('readings', () => {
  it('distance from the daily open is positive in the setup direction', () => {
    expect(dayOpenDistPct('long', 110, 100)).toBeCloseTo(10, 10);
    expect(dayOpenDistPct('short', 90, 100)).toBeCloseTo(10, 10);
    expect(dayOpenDistPct('long', 110, null)).toBeNull();
  });

  it('OI change over 24h, null when either end is missing', () => {
    expect(oiChangePct(110, 100)).toBeCloseTo(10, 10);
    expect(oiChangePct(null, 100)).toBeNull();
    expect(oiChangePct(110, 0)).toBeNull();
  });
});
