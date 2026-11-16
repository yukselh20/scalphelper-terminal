import { describe, expect, it } from 'vitest';
import { TIMEFRAMES, isTimeframeId, timeframeMs, toBinanceInterval, toOiPeriod, timeframeLabel } from './timeframes';

describe('timeframes', () => {
  it('lists the nine timeframes in order with their labels', () => {
    expect(TIMEFRAMES.map((t) => t.id)).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1mo']);
    expect(TIMEFRAMES.map((t) => t.label)).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', 'D', '1W', 'M']);
    expect(timeframeLabel('1mo')).toBe('M');
  });

  it('maps every timeframe to its Binance kline interval', () => {
    expect(TIMEFRAMES.map((t) => toBinanceInterval(t.id))).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']);
  });

  it('keeps one minute and one month apart', () => {
    expect(toBinanceInterval('1m')).toBe('1m');
    expect(toBinanceInterval('1mo')).toBe('1M');
    expect(toBinanceInterval('1m')).not.toBe(toBinanceInterval('1mo'));
  });

  it('maps D / 1W / M to 1d / 1w / 1M', () => {
    expect(toBinanceInterval('1d')).toBe('1d');
    expect(toBinanceInterval('1w')).toBe('1w');
    expect(toBinanceInterval('1mo')).toBe('1M');
  });

  it('maps every timeframe to an open-interest history period', () => {
    expect(TIMEFRAMES.map((t) => toOiPeriod(t.id))).toEqual(['5m', '5m', '15m', '30m', '1h', '4h', '1d', '1d', '1d']);
  });

  it('accepts only exact lowercase ids', () => {
    expect(isTimeframeId('1mo')).toBe(true);
    expect(isTimeframeId('1m')).toBe(true);
    expect(isTimeframeId('1M')).toBe(false);
    expect(isTimeframeId('M')).toBe(false);
    expect(isTimeframeId('D')).toBe(false);
    expect(isTimeframeId('2h')).toBe(false);
    expect(isTimeframeId('')).toBe(false);
  });
});

describe('timeframeMs', () => {
  it('timeframeMs gives the bar length', () => {
    expect(timeframeMs('1m')).toBe(60_000);
    expect(timeframeMs('4h')).toBe(14_400_000);
    expect(timeframeMs('1d')).toBe(86_400_000);
    expect(timeframeMs('1w')).toBe(604_800_000);
    expect(timeframeMs('1mo')).toBe(2_592_000_000);
  });
});
