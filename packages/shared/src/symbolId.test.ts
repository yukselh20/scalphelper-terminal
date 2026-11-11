import { describe, expect, it } from 'vitest';
import { idToSlug, slugToId, toBinanceSymbol, toSymbolId } from './symbolId';

describe('symbolId', () => {
  it('converts Binance symbols to ids and back', () => {
    expect(toSymbolId('BTCUSDT')).toBe('BTCUSDT_PERP');
    expect(toBinanceSymbol('BTCUSDT_PERP')).toBe('BTCUSDT');
    expect(toBinanceSymbol(toSymbolId('1000PEPEUSDT'))).toBe('1000PEPEUSDT');
  });

  it('converts ids to URL slugs and back', () => {
    expect(idToSlug('BTCUSDT_PERP')).toBe('btcusdt-perp');
    expect(slugToId('btcusdt-perp')).toBe('BTCUSDT_PERP');
    expect(slugToId(idToSlug('1000PEPEUSDT_PERP'))).toBe('1000PEPEUSDT_PERP');
  });
});
