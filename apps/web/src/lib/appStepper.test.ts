import type { SymbolInfo, WatchRow } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTabsStore } from '../stores/tabsStore';
import { selectListRows, useWatchlistStore } from '../stores/watchlistStore';
import { createAppStepper } from './appStepper';

const sym = (id: string, kind: 'crypto' | 'tradfi' = 'crypto'): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind });
const row = (id: string, volUsd: number): WatchRow => ({ id, price: 1, chgPct: null, volUsd, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null });
const wl = () => useWatchlistStore.getState();

function setup() {
  const tabs = createTabsStore({ onChange: () => {} });
  const app = createAppStepper(tabs);
  return { tabs, app, coin: () => tabs.getState().activeTab().symbolId };
}

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, '', '/');
  wl().reset();
  // By volume: XAU (TradFi), BTC, ETH, SOL.
  wl().setSymbols([sym('BTCUSDT_PERP'), sym('ETHUSDT_PERP'), sym('SOLUSDT_PERP'), sym('XAUUSDT_PERP', 'tradfi')]);
  wl().applyBatch(true, [row('BTCUSDT_PERP', 400), row('ETHUSDT_PERP', 300), row('SOLUSDT_PERP', 200), row('XAUUSDT_PERP', 900)]);
});
afterEach(() => vi.useRealTimers());

describe('createAppStepper', () => {
  it('Down loads the next coin of the list into the active tab without a new history entry', () => {
    const { app, coin } = setup();
    const entries = window.history.length;
    app.stepper.keyDown('ArrowDown', false);
    expect(coin()).toBe('ETHUSDT_PERP');
    expect(window.location.pathname).toBe('/chart/binance/ethusdt-perp');
    expect(window.history.length).toBe(entries);
    app.stepper.dispose();
  });

  it('asks for the coin after it to be warmed, and freezes the list order', () => {
    const { app } = setup();
    app.stepper.keyDown('ArrowDown', false);
    expect(wl().preloadTarget).toBe('SOLUSDT_PERP');
    expect(wl().frozenOrder).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    vi.advanceTimersByTime(10_000);
    expect(wl().frozenOrder).toBeNull();
    app.stepper.dispose();
  });

  it('steps through the list as filtered: Crypto by default, everything under All', () => {
    const { app, coin } = setup();
    app.stepper.keyDown('ArrowUp', false); // BTC is the first Crypto row
    expect(coin()).toBe('BTCUSDT_PERP');
    app.setMarketFilter('all');
    app.stepper.keyDown('ArrowUp', false);
    expect(coin()).toBe('XAUUSDT_PERP');
    app.stepper.dispose();
  });

  it('follows the search text', () => {
    const { app, coin } = setup();
    wl().setSearch('sol');
    app.stepper.keyDown('ArrowDown', false); // BTC is not in the list: first row
    expect(coin()).toBe('SOLUSDT_PERP');
    app.stepper.dispose();
  });

  it('a filter change is remembered in the workspace and releases a frozen order at once', () => {
    const { app, tabs } = setup();
    app.stepper.keyDown('ArrowDown', false);
    expect(wl().frozenOrder).not.toBeNull();
    app.setMarketFilter('tradfi');
    expect(tabs.getState().workspace.settings.marketFilter).toBe('tradfi');
    expect(wl().frozenOrder).toBeNull();
    app.stepper.dispose();
  });

  it('a click loads the coin with a history entry and warms the row below it', () => {
    const { app, coin } = setup();
    const entries = window.history.length;
    app.select('ETHUSDT_PERP');
    expect(coin()).toBe('ETHUSDT_PERP');
    expect(window.history.length).toBe(entries + 1);
    expect(wl().preloadTarget).toBe('SOLUSDT_PERP');
  });

  it('Ctrl+click opens a tab in the background and leaves the active coin alone', () => {
    const { app, tabs, coin } = setup();
    app.openTab('SOLUSDT_PERP');
    expect(coin()).toBe('BTCUSDT_PERP');
    expect(tabs.getState().workspace.tabs.map((t) => t.symbolId)).toEqual(['BTCUSDT_PERP', 'SOLUSDT_PERP']);
  });

  it('a held key moves the highlight and loads once on release', () => {
    const { app, coin } = setup();
    app.stepper.keyDown('ArrowDown', false);
    app.stepper.keyDown('ArrowDown', true);
    expect(wl().highlightId).toBe('SOLUSDT_PERP');
    expect(coin()).toBe('ETHUSDT_PERP');
    app.stepper.keyUp('ArrowDown');
    expect(coin()).toBe('SOLUSDT_PERP');
    expect(wl().highlightId).toBeNull();
    app.stepper.dispose();
  });
});

describe('createAppStepper in a user list', () => {
  const inSignals = (symbols: string[]) => {
    const made = setup();
    made.tabs.getState().hydrate({ ...made.tabs.getState().file, lists: [{ id: 'signals', name: 'Signals', symbols }], activeListId: 'signals' });
    return made;
  };

  it('steps in the pasted order', () => {
    const { app, coin } = inSignals(['SOLUSDT_PERP', 'BTCUSDT_PERP', 'ETHUSDT_PERP']);
    app.stepper.keyDown('ArrowDown', false);
    expect(coin()).toBe('ETHUSDT_PERP');
    expect(wl().preloadTarget).toBeNull();
    app.stepper.keyDown('ArrowUp', false);
    expect(coin()).toBe('BTCUSDT_PERP');
    expect(wl().preloadTarget).toBe('SOLUSDT_PERP');
    app.stepper.dispose();
  });

  it('loads the first listed row when the active coin is not in the list', () => {
    const { app, coin } = inSignals(['GONEUSDT_PERP', 'SOLUSDT_PERP', 'ETHUSDT_PERP']);
    app.stepper.keyDown('ArrowDown', false);
    expect(coin()).toBe('SOLUSDT_PERP');
    app.stepper.dispose();
  });

  it('does nothing in an empty list or one holding only delisted coins', () => {
    for (const symbols of [[], ['GONEUSDT_PERP', 'OLDUSDT_PERP']]) {
      const { app, coin } = inSignals(symbols);
      app.stepper.keyDown('ArrowDown', false);
      app.stepper.keyDown('ArrowDown', false);
      expect(coin()).toBe('BTCUSDT_PERP');
      app.stepper.dispose();
    }
  });

  it('skips a delisted row in the middle', () => {
    const { app, coin } = inSignals(['BTCUSDT_PERP', 'GONEUSDT_PERP', 'SOLUSDT_PERP']);
    app.stepper.keyDown('ArrowDown', false);
    expect(coin()).toBe('SOLUSDT_PERP');
    app.stepper.dispose();
  });

  it('keeps a delisted row where it was shown while the order is frozen', () => {
    const { app, tabs } = inSignals(['BTCUSDT_PERP', 'GONEUSDT_PERP', 'SOLUSDT_PERP', 'ETHUSDT_PERP']);
    const shown = () => selectListRows(wl(), tabs.getState().file.lists[0]!).map((item) => item.id);
    app.stepper.keyDown('ArrowDown', false);
    expect(wl().frozenOrder).not.toBeNull();
    expect(shown()).toEqual(['BTCUSDT_PERP', 'GONEUSDT_PERP', 'SOLUSDT_PERP', 'ETHUSDT_PERP']);
    app.stepper.dispose();
  });

  it('after the active coin is removed from the list, Down loads the row that followed it and Up the one before', () => {
    for (const [key, expected] of [['ArrowDown', 'ETHUSDT_PERP'], ['ArrowUp', 'BTCUSDT_PERP']] as const) {
      wl().releaseOrder();
      const { app, tabs, coin } = inSignals(['BTCUSDT_PERP', 'SOLUSDT_PERP', 'ETHUSDT_PERP', 'XAUUSDT_PERP']);
      tabs.getState().loadCoin('SOLUSDT_PERP');
      tabs.getState().removeFromList('signals', 'SOLUSDT_PERP');
      app.stepper.keyDown(key, false);
      expect(coin()).toBe(expected);
      app.stepper.dispose();
    }
  });

  it('a removed coin that was not the active one does not change where stepping starts', () => {
    const { app, tabs, coin } = inSignals(['BTCUSDT_PERP', 'SOLUSDT_PERP', 'ETHUSDT_PERP']);
    tabs.getState().loadCoin('GONEUSDT_PERP');
    tabs.getState().removeFromList('signals', 'SOLUSDT_PERP');
    app.stepper.keyDown('ArrowDown', false);
    expect(coin()).toBe('BTCUSDT_PERP');
    app.stepper.dispose();
  });

  it('ignores the market filter and the search box', () => {
    const { app, coin } = inSignals(['BTCUSDT_PERP', 'XAUUSDT_PERP']);
    wl().setSearch('eth');
    app.stepper.keyDown('ArrowDown', false);
    expect(coin()).toBe('XAUUSDT_PERP');
    app.stepper.dispose();
  });
});
