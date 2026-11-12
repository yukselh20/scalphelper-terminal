import { TIMEFRAMES } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { buildChartPath, parseChartPath } from './route';

describe('chart route', () => {
  it('builds a readable path', () => {
    expect(buildChartPath('BTCUSDT_PERP', '1h')).toBe('/chart/binance/btcusdt-perp/1h');
    expect(buildChartPath('1000PEPEUSDT_PERP', '1mo')).toBe('/chart/binance/1000pepeusdt-perp/1mo');
  });

  it('parses what it builds, for every timeframe', () => {
    for (const tf of TIMEFRAMES) {
      expect(parseChartPath(buildChartPath('WLDUSDT_PERP', tf.id))).toEqual({ symbolId: 'WLDUSDT_PERP', tf: tf.id });
    }
  });

  it('tells month from minute', () => {
    expect(parseChartPath('/chart/binance/btcusdt-perp/1mo')?.tf).toBe('1mo');
    expect(parseChartPath('/chart/binance/btcusdt-perp/1m')?.tf).toBe('1m');
    expect(parseChartPath('/chart/binance/btcusdt-perp/1M')).toBeNull();
  });

  it('accepts a trailing slash', () => {
    expect(parseChartPath('/chart/binance/btcusdt-perp/4h/')).toEqual({ symbolId: 'BTCUSDT_PERP', tf: '4h' });
  });

  it.each(['/', '', '/chart', '/chart/binance/btcusdt-perp', '/chart/bybit/btcusdt-perp/1h', '/chart/binance/btcusdt-perp/2h', '/chart/binance//1h', '/chart/binance/<script>/1h', '/other/binance/btcusdt-perp/1h'])(
    'returns null for %s',
    (path) => {
      expect(parseChartPath(path)).toBeNull();
    },
  );
});
