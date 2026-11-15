import { describe, expect, it } from 'vitest';
import { candleCloseMs } from './chartData';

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
