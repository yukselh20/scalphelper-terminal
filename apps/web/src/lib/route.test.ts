import { describe, expect, it } from 'vitest';
import { buildCoinPath, parseCoinPath } from './route';

describe('coin route', () => {
  it('builds a readable path', () => {
    expect(buildCoinPath('BTCUSDT_PERP')).toBe('/chart/binance/btcusdt-perp');
    expect(buildCoinPath('1000PEPEUSDT_PERP')).toBe('/chart/binance/1000pepeusdt-perp');
  });

  it('parses what it builds', () => {
    expect(parseCoinPath(buildCoinPath('WLDUSDT_PERP'))).toEqual({ symbolId: 'WLDUSDT_PERP' });
  });

  it('accepts a trailing slash and the Milestone 1 form with a timeframe', () => {
    expect(parseCoinPath('/chart/binance/btcusdt-perp/')).toEqual({ symbolId: 'BTCUSDT_PERP' });
    expect(parseCoinPath('/chart/binance/btcusdt-perp/4h')).toEqual({ symbolId: 'BTCUSDT_PERP' });
    expect(parseCoinPath('/chart/binance/btcusdt-perp/1mo/')).toEqual({ symbolId: 'BTCUSDT_PERP' });
  });

  it.each(['/', '', '/chart', '/chart/binance', '/chart/bybit/btcusdt-perp', '/chart/binance//1h', '/chart/binance/<script>', '/other/binance/btcusdt-perp', '/chart/binance/btcusdt-perp/1h/extra'])(
    'returns null for %s',
    (path) => {
      expect(parseCoinPath(path)).toBeNull();
    },
  );
});
