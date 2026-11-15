import { defaultWorkspace, type Workspace } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEY, localWorkspaceStorage, type WorkspaceStorage } from '../lib/workspaceStorage';
import { buildCoinPath, parseCoinPath } from '../lib/route';
import { switchTiming } from '../lib/switchTiming';
import { createTabsStore } from './tabsStore';

function memoryStorage(initial: Workspace | null = null) {
  const saved: Workspace[] = [];
  const storage: WorkspaceStorage = { load: () => initial, save: (ws) => void saved.push(ws) };
  return { storage, saved };
}
const make = (initial: Workspace | null = null) => {
  const { storage, saved } = memoryStorage(initial);
  const store = createTabsStore(storage);
  return { store, saved, get: () => store.getState(), active: () => store.getState().activeTab() };
};

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState(null, '', '/');
  window.localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe('coin route', () => {
  it('describes only the coin', () => {
    expect(buildCoinPath('1000PEPEUSDT_PERP')).toBe('/chart/binance/1000pepeusdt-perp');
    expect(parseCoinPath('/chart/binance/wldusdt-perp')).toEqual({ symbolId: 'WLDUSDT_PERP' });
    expect(parseCoinPath('/chart/binance/wldusdt-perp/')).toEqual({ symbolId: 'WLDUSDT_PERP' });
  });

  it('still accepts the Milestone 1 form and ignores its timeframe', () => {
    expect(parseCoinPath('/chart/binance/btcusdt-perp/4h')).toEqual({ symbolId: 'BTCUSDT_PERP' });
    expect(parseCoinPath('/chart/binance/btcusdt-perp/whatever/')).toEqual({ symbolId: 'BTCUSDT_PERP' });
  });

  it.each(['/', '', '/chart', '/chart/bybit/btcusdt-perp', '/chart/binance//1h', '/chart/binance/<script>', '/chart/binance/a/b/c'])('returns null for %s', (path) => {
    expect(parseCoinPath(path)).toBeNull();
  });
});

describe('tabsStore', () => {
  it('starts from the default workspace when nothing is saved', () => {
    const { get, active } = make();
    expect(get().workspace.tabs).toHaveLength(1);
    expect(active().symbolId).toBe('BTCUSDT_PERP');
    expect(active().panes.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d']);
  });

  it('restores the saved workspace', () => {
    let n = 0;
    const saved = defaultWorkspace(() => `s${++n}`);
    saved.tabs[0]!.symbolId = 'SOLUSDT_PERP';
    expect(make(saved).active().symbolId).toBe('SOLUSDT_PERP');
  });

  it('loads the coin named in the URL into the active tab', () => {
    window.history.replaceState(null, '', '/chart/binance/wldusdt-perp/5m');
    expect(make().active().symbolId).toBe('WLDUSDT_PERP');
  });

  it('puts the coin in the URL: a new history entry for a click, a replaced one for a step', () => {
    const { get } = make();
    const before = window.history.length;
    get().loadCoin('ETHUSDT_PERP');
    expect(window.location.pathname).toBe('/chart/binance/ethusdt-perp');
    expect(window.history.length).toBe(before + 1);
    get().loadCoin('SOLUSDT_PERP', { replace: true });
    expect(window.location.pathname).toBe('/chart/binance/solusdt-perp');
    expect(window.history.length).toBe(before + 1);
  });

  it('keeps the query string when the coin changes the URL, so ?perf=1 survives stepping', () => {
    window.history.replaceState(null, '', '/?perf=1');
    const { get } = make();
    get().loadCoin('ETHUSDT_PERP', { replace: true });
    expect(window.location.pathname + window.location.search).toBe('/chart/binance/ethusdt-perp?perf=1');
    get().loadCoin('SOLUSDT_PERP');
    expect(window.location.pathname + window.location.search).toBe('/chart/binance/solusdt-perp?perf=1');
  });

  it('follows the browser back button', () => {
    const { get, active } = make();
    get().loadCoin('ETHUSDT_PERP');
    window.history.replaceState(null, '', '/chart/binance/btcusdt-perp');
    get().syncFromLocation();
    expect(active().symbolId).toBe('BTCUSDT_PERP');
  });

  it('shows the active tab\'s coin in the URL when tabs change', () => {
    const { get } = make();
    get().openTab('ETHUSDT_PERP');
    expect(window.location.pathname).toBe('/'); // opened in the background
    const eth = get().workspace.tabs[1]!.id;
    get().activateTab(eth);
    expect(window.location.pathname).toBe('/chart/binance/ethusdt-perp');
    get().closeTab(eth);
    expect(window.location.pathname).toBe('/chart/binance/btcusdt-perp');
  });

  it('remembers which tabs were active most recently, for pre-load order', () => {
    const { get } = make();
    get().openTab('ETHUSDT_PERP');
    get().openTab('SOLUSDT_PERP');
    const [btc, eth, sol] = get().workspace.tabs.map((t) => t.id) as [string, string, string];
    get().activateTab(sol);
    get().activateTab(eth);
    expect(get().recentTabIds).toEqual([eth, sol, btc]);
    get().closeTab(sol);
    expect(get().recentTabIds).toEqual([eth, btc]);
  });

  it('saves 300 ms after the last change, once', () => {
    const { get, saved } = make();
    get().loadCoin('ETHUSDT_PERP');
    get().addPane();
    vi.advanceTimersByTime(299);
    expect(saved).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(saved).toHaveLength(1);
    expect(saved[0]!.tabs[0]!.panes).toHaveLength(5);
    get().loadCoin('ETHUSDT_PERP'); // no change: nothing to save
    vi.advanceTimersByTime(1000);
    expect(saved).toHaveLength(1);
  });

  it('exposes the pane and indicator actions', () => {
    const { get, active } = make();
    const pane = active().panes[0]!;
    get().setPaneTf(pane.id, '1h');
    get().addIndicator(pane.id, 'ema');
    const ema = active().panes[0]!.indicators.at(-1)!;
    get().updateIndicator(pane.id, ema.id, { visible: false });
    get().moveIndicator(pane.id, pane.indicators[1]!.id, 1);
    get().removeIndicator(pane.id, pane.indicators[0]!.id);
    get().removePane(active().panes[3]!.id);
    get().setMarketFilter('all');
    get().newTab();
    expect(get().workspace.tabs).toHaveLength(2);
    const first = get().workspace.tabs[0]!;
    expect(first.panes.map((p) => p.tf)).toEqual(['1h', '5m', '4h']);
    expect(first.panes[0]!.indicators.map((i) => [i.defId, i.visible])).toEqual([['oi', true], ['volume', true], ['rsi', true], ['stochrsi', true], ['ema', false]]);
    expect(get().workspace.settings.marketFilter).toBe('all');
    const all = get().workspace.tabs.flatMap((t) => [t.id, ...t.panes.flatMap((p) => [p.id, ...p.indicators.map((i) => i.id)])]);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('localWorkspaceStorage', () => {
  it('round-trips a workspace', () => {
    const ws = make().get().workspace;
    localWorkspaceStorage.save(ws);
    expect(localWorkspaceStorage.load()).toEqual(ws);
  });

  it('gives null for nothing, for corrupt JSON and for an older or foreign shape', () => {
    expect(localWorkspaceStorage.load()).toBeNull();
    window.localStorage.setItem(STORAGE_KEY, '{not json');
    expect(localWorkspaceStorage.load()).toBeNull();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 0, symbol: 'BTCUSDT_PERP' }));
    expect(localWorkspaceStorage.load()).toBeNull();
  });

  it('starts the app from the default when the saved workspace is unusable', () => {
    window.localStorage.setItem(STORAGE_KEY, '{"version":1,"tabs":[{"id":"t","symbolId":"X","panes":[]}]}');
    const store = createTabsStore(localWorkspaceStorage);
    expect(store.getState().activeTab().symbolId).toBe('BTCUSDT_PERP');
  });

  it('does not throw when storage is unavailable', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => localWorkspaceStorage.save(make().get().workspace)).not.toThrow();
    spy.mockRestore();
  });
});

describe('tabsStore switch measurements', () => {
  beforeEach(() => switchTiming.clear());
  /** Every pane of the active tab reports that it painted; returns the measurement that completes, if any. */
  const paint = (get: () => ReturnType<ReturnType<typeof make>['get']>) => {
    for (const pane of get().activeTab().panes) switchTiming.paneCandles(pane.id, 'hit');
    return switchTiming.records().at(-1);
  };

  it('starts a coin measurement when the active tab gets another coin', () => {
    const { get } = make();
    get().loadCoin('ETHUSDT_PERP');
    expect(paint(get)).toMatchObject({ case: 'cached', symbolId: 'ETHUSDT_PERP', panes: 4 });
  });

  it('starts one for an arrow step and for the back button too', () => {
    const { get } = make();
    get().loadCoin('ETHUSDT_PERP', { replace: true });
    expect(paint(get)?.symbolId).toBe('ETHUSDT_PERP');
    window.history.replaceState(null, '', '/chart/binance/solusdt-perp');
    get().syncFromLocation();
    expect(paint(get)?.symbolId).toBe('SOLUSDT_PERP');
    expect(switchTiming.records()).toHaveLength(2);
  });

  it('starts a tab measurement when another tab becomes active, also by closing the active one', () => {
    const { get } = make();
    get().openTab('ETHUSDT_PERP');
    const [btc, eth] = get().workspace.tabs;
    get().activateTab(eth!.id);
    expect(paint(get)).toMatchObject({ case: 'tab', symbolId: 'ETHUSDT_PERP' });
    get().closeTab(eth!.id);
    expect(get().workspace.activeTabId).toBe(btc!.id);
    expect(paint(get)).toMatchObject({ case: 'tab', symbolId: 'BTCUSDT_PERP' });
  });

  it('starts none when the charts on screen do not change', () => {
    const { get } = make();
    get().loadCoin('BTCUSDT_PERP'); // already the coin
    get().openTab('ETHUSDT_PERP'); // opens in the background
    get().addIndicator(get().activeTab().panes[0]!.id, 'ema');
    expect(paint(get)).toBeUndefined();
  });
});
