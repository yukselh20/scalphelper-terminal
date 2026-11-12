import { beforeEach, describe, expect, it } from 'vitest';
import { useChartStore } from './chartStore';

const store = () => useChartStore.getState();

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  store().syncFromLocation();
});

describe('chartStore', () => {
  it('defaults to BTCUSDT perpetual on the 1h timeframe', () => {
    expect(store().symbolId).toBe('BTCUSDT_PERP');
    expect(store().tf).toBe('1h');
  });

  it('reads the symbol and timeframe from the URL', () => {
    window.history.replaceState(null, '', '/chart/binance/wldusdt-perp/5m');
    store().syncFromLocation();
    expect(store().symbolId).toBe('WLDUSDT_PERP');
    expect(store().tf).toBe('5m');
  });

  it('puts the symbol in the URL when it changes', () => {
    store().setSymbol('ETHUSDT_PERP');
    expect(store().symbolId).toBe('ETHUSDT_PERP');
    expect(window.location.pathname).toBe('/chart/binance/ethusdt-perp/1h');
  });

  it('puts the timeframe in the URL when it changes, keeping the symbol', () => {
    store().setSymbol('ETHUSDT_PERP');
    store().setTf('1mo');
    expect(window.location.pathname).toBe('/chart/binance/ethusdt-perp/1mo');
    expect(store().tf).toBe('1mo');
  });

  it('adds one history entry per change, and none when nothing changed', () => {
    const before = window.history.length;
    store().setSymbol('ETHUSDT_PERP');
    store().setSymbol('ETHUSDT_PERP');
    store().setTf('1h');
    expect(window.history.length).toBe(before + 1);
  });

  it('falls back to BTCUSDT when the symbol in the URL is not listed', () => {
    window.history.replaceState(null, '', '/chart/binance/nopeusdt-perp/4h');
    store().syncFromLocation();
    expect(store().symbolId).toBe('NOPEUSDT_PERP');
    store().ensureKnownSymbol(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    expect(store().symbolId).toBe('BTCUSDT_PERP');
    expect(store().tf).toBe('4h');
    expect(window.location.pathname).toBe('/chart/binance/btcusdt-perp/4h');
  });

  it('keeps a listed symbol, and does nothing before the list has loaded', () => {
    store().setSymbol('ETHUSDT_PERP');
    store().ensureKnownSymbol([]);
    store().ensureKnownSymbol(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    expect(store().symbolId).toBe('ETHUSDT_PERP');
  });
});
