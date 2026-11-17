import { describe, expect, it } from 'vitest';
import { buildUniverse } from './universe';

describe('buildUniverse', () => {
  const info = { symbols: [{ symbol: 'XAUUSDT', contractType: 'TRADIFI_PERPETUAL' }, { symbol: 'BTCUSDT', contractType: 'PERPETUAL' }] };

  it('keeps USDT perpetual folders and classifies TradFi from exchangeInfo', () => {
    const u = buildUniverse(['data/futures/um/monthly/klines/BTCUSDT/', 'BTCUSDT_250328/', 'ETHUSDC/', 'XAUUSDT/'], [], info);
    expect(u).toEqual([
      { binance: 'BTCUSDT', id: 'BTCUSDT_PERP', kind: 'crypto' },
      { binance: 'XAUUSDT', id: 'XAUUSDT_PERP', kind: 'tradfi' },
    ]);
  });

  it('a delisted symbol absent from exchangeInfo is crypto', () => {
    expect(buildUniverse(['FOOUSDT/'], [], info)).toEqual([{ binance: 'FOOUSDT', id: 'FOOUSDT_PERP', kind: 'crypto' }]);
  });

  it('the static list makes a symbol TradFi without exchangeInfo', () => {
    expect(buildUniverse(['TSLAUSDT/'], ['TSLAUSDT'], null)[0]!.kind).toBe('tradfi');
  });
});
