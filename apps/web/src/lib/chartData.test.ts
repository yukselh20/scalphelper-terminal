import type { Candle } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { barTimeFor, candleCloseMs, emaPoints, mergeBar } from './chartData';

const candle = (t: number, c = 1): Candle => ({ t, o: c, h: c, l: c, c, v: 1 });

describe('mergeBar', () => {
  it('replaces the last bar when the time matches', () => {
    const candles = [candle(0), candle(60, 5)];
    expect(mergeBar(candles, candle(60, 9))).toBe('updated');
    expect(candles).toEqual([candle(0), candle(60, 9)]);
  });

  it('appends a newer bar', () => {
    const candles = [candle(0)];
    expect(mergeBar(candles, candle(60))).toBe('appended');
    expect(candles).toHaveLength(2);
  });

  it('ignores a bar older than the last one', () => {
    const candles = [candle(0), candle(60)];
    expect(mergeBar(candles, candle(0, 9))).toBe('ignored');
    expect(candles).toEqual([candle(0), candle(60)]);
  });

  it('starts an empty series', () => {
    const candles: Candle[] = [];
    expect(mergeBar(candles, candle(60))).toBe('appended');
    expect(candles).toEqual([candle(60)]);
  });
});

describe('emaPoints', () => {
  it('returns points only where the average exists', () => {
    const candles = [1, 2, 3, 4, 5].map((c, i) => candle(i * 60, c));
    expect(emaPoints(candles, 3)).toEqual([
      { time: 120, value: 2 },
      { time: 180, value: 3 },
      { time: 240, value: 4 },
    ]);
  });

  it('returns nothing for a series shorter than the period', () => {
    expect(emaPoints([candle(0)], 50)).toEqual([]);
  });
});

describe('barTimeFor', () => {
  const candles = [candle(0), candle(60), candle(120)];

  it('finds the bar that contains a moment', () => {
    expect(barTimeFor(candles, 61_000)).toBe(60);
    expect(barTimeFor(candles, 119_999)).toBe(60);
    expect(barTimeFor(candles, 120_000)).toBe(120);
  });

  it('uses the last bar for moments after it', () => {
    expect(barTimeFor(candles, 999_000)).toBe(120);
  });

  it('returns null before the first bar or with no bars', () => {
    expect(barTimeFor(candles, -5)).toBeNull();
    expect(barTimeFor([], 1000)).toBeNull();
  });
});

describe('candleCloseMs', () => {
  const open = Date.UTC(2026, 10, 12, 10, 0, 0) / 1000;

  it('adds the timeframe length for fixed timeframes', () => {
    expect(candleCloseMs(open, '1m')).toBe(open * 1000 + 60_000);
    expect(candleCloseMs(open, '15m')).toBe(open * 1000 + 15 * 60_000);
    expect(candleCloseMs(open, '4h')).toBe(open * 1000 + 4 * 3_600_000);
    expect(candleCloseMs(open, '1d')).toBe(open * 1000 + 86_400_000);
    expect(candleCloseMs(open, '1w')).toBe(open * 1000 + 7 * 86_400_000);
  });

  it('closes a monthly candle at the start of the next month, not after one minute', () => {
    const november = Date.UTC(2026, 10, 1) / 1000;
    expect(candleCloseMs(november, '1mo')).toBe(Date.UTC(2026, 11, 1));
    const december = Date.UTC(2026, 11, 1) / 1000;
    expect(candleCloseMs(december, '1mo')).toBe(Date.UTC(2027, 0, 1));
    const february = Date.UTC(2028, 1, 1) / 1000;
    expect(candleCloseMs(february, '1mo')).toBe(Date.UTC(2028, 2, 1));
  });
});
