import { describe, expect, it } from 'vitest';
import { parseSymbols } from '../../server/src/symbols';
import { buildUniverse } from './universe';

/** exchangeInfo rows as Binance sends them (the fields both sides read). */
const row = (symbol: string, contractType: string, underlyingType: string, underlyingSubType: string[], status = 'TRADING') => ({
  symbol,
  status,
  contractType,
  underlyingType,
  underlyingSubType,
  quoteAsset: 'USDT',
  baseAsset: symbol.replace(/USDT$/, ''),
  quantityPrecision: 0,
  filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.01' }],
});
const info = {
  symbols: [
    row('BTCUSDT', 'PERPETUAL', 'COIN', ['Layer-1']),
    row('XAUUSDT', 'TRADIFI_PERPETUAL', 'COMMODITY', ['TradFi']),
    row('TSLAUSDT', 'TRADIFI_PERPETUAL', 'EQUITY', ['TradFi']),
    row('SPACEXUSDT', 'TRADIFI_PERPETUAL', 'PREMARKET', ['Pre-IPO', 'TradFi']),
    row('BTCDOMUSDT', 'PERPETUAL', 'INDEX', []),
    row('OLDTFUSDT', 'TRADIFI_PERPETUAL', 'EQUITY', ['TradFi'], 'SETTLING'),
  ],
};

describe('buildUniverse', () => {
  it('keeps USDT perpetual folders and classifies TradFi from exchangeInfo', () => {
    const u = buildUniverse(['data/futures/um/monthly/klines/BTCUSDT/', 'BTCUSDT_250328/', 'ETHUSDC/', 'XAUUSDT/'], info);
    expect(u).toEqual([
      { binance: 'BTCUSDT', id: 'BTCUSDT_PERP', kind: 'crypto' },
      { binance: 'XAUUSDT', id: 'XAUUSDT_PERP', kind: 'tradfi' },
    ]);
  });

  it('a delisted TradFi symbol that exchangeInfo still lists (SETTLING) is TradFi; one absent from it is crypto', () => {
    expect(buildUniverse(['OLDTFUSDT/', 'FOOUSDT/'], info).map((s) => s.kind)).toEqual(['crypto', 'tradfi']);
  });

  it('classifies every trading symbol as the live symbol list does (one shared rule)', () => {
    const live = new Map(parseSymbols(info, []).map((s) => [s.id, s.kind]));
    const backtest = buildUniverse(info.symbols.map((s) => `${s.symbol}/`), info).filter((s) => live.has(s.id));
    expect(backtest).toHaveLength(5);
    for (const s of backtest) expect(s.kind).toBe(live.get(s.id));
    expect(backtest.filter((s) => s.kind === 'tradfi').map((s) => s.binance)).toEqual(['SPACEXUSDT', 'TSLAUSDT', 'XAUUSDT']);
  });
});
