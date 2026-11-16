import { defaultChecklist, defaultWorkspace, defaultWorkspaceFile, fromV1, type Workspace } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEY, readV1Workspace, removeV1Workspace } from '../lib/workspaceStorage';
import { buildCoinPath, parseCoinPath } from '../lib/route';
import { switchTiming } from '../lib/switchTiming';
import { checklistRows, createTabsStore } from './tabsStore';
import { useWatchlistStore } from './watchlistStore';

const make = (initial: Workspace | null = null) => {
  const onChange = vi.fn();
  const store = createTabsStore({ onChange });
  let n = 0;
  if (initial) store.getState().hydrate(fromV1(initial, () => `f${++n}`));
  return { store, onChange, get: () => store.getState(), active: () => store.getState().activeTab() };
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

  it('reports each real change once, and nothing for a change that changes nothing', () => {
    const { get, onChange } = make();
    get().loadCoin('ETHUSDT_PERP');
    get().addPane();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(get().file.layouts[0]!.state.tabs[0]!.panes).toHaveLength(5);
    get().loadCoin('ETHUSDT_PERP'); // no change
    get().activateTab('nope');
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('is not loaded until hydrated, and hydrate and setRev do not report a change', () => {
    const { get, onChange } = make();
    expect(get().loaded).toBe(false);
    let n = 0;
    const file = defaultWorkspaceFile(() => `h${++n}`);
    get().hydrate({ ...file, rev: 7 });
    expect(get().loaded).toBe(true);
    expect(get().file.rev).toBe(7);
    expect(get().workspace.tabs).toBe(file.layouts[0]!.state.tabs);
    const ws = get().workspace;
    get().setRev(8);
    expect(get().file.rev).toBe(8);
    expect(get().workspace).toBe(ws);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('applies the URL coin to a hydrated file, as at start', () => {
    window.history.replaceState(null, '', '/chart/binance/wldusdt-perp');
    const { get } = make();
    let n = 0;
    get().hydrate(defaultWorkspaceFile(() => `h${++n}`));
    expect(get().activeTab().symbolId).toBe('WLDUSDT_PERP');
  });

  it('keeps the workspace object while only the file around it changes', () => {
    const { get } = make();
    const ws = get().workspace;
    get().setRev(3);
    expect(get().workspace).toBe(ws);
    get().loadCoin('ETHUSDT_PERP');
    expect(get().workspace).not.toBe(ws);
    expect(get().file.layouts[0]!.state.tabs).toBe(get().workspace.tabs);
  });

  it('replaces the whole file on import, keeping the current rev, and reports it', () => {
    const { get, onChange } = make();
    get().setRev(12);
    let n = 0;
    const imported = { ...defaultWorkspaceFile(() => `i${++n}`), rev: 3, activeListId: 'signals' };
    get().replaceFile(imported);
    expect(get().file.rev).toBe(12);
    expect(get().file.activeListId).toBe('signals');
    expect(get().workspace.tabs).toBe(imported.layouts[0]!.state.tabs);
    expect(onChange).toHaveBeenCalledTimes(1);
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

describe('tabsStore panels', () => {
  const hydrated = () => {
    const made = make();
    let n = 0;
    made.get().hydrate(defaultWorkspaceFile(() => `p${++n}`));
    made.onChange.mockClear();
    return made;
  };
  const layoutState = (get: ReturnType<typeof make>['get']) => get().file.layouts[0]!.state;

  it('stores the dock arrangement without touching the workspace view', () => {
    const { get, onChange } = hydrated();
    const ws = get().workspace;
    get().setDock({ grid: 1 });
    expect(layoutState(get).dock).toEqual({ grid: 1 });
    expect(get().workspace).toBe(ws);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('refuses to close the coin tabs and the lists', () => {
    const { get, onChange } = hydrated();
    get().closePanel('coinTabs');
    get().closePanel('lists');
    expect(layoutState(get).panels.map((p) => p.kind)).toContain('coinTabs');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('adds a reference panel, closes and restores a placeholder', () => {
    const { get, onChange } = hydrated();
    get().addReferencePanel();
    expect(layoutState(get).reference).toHaveLength(2);
    get().closePanel('news');
    expect(layoutState(get).panels.some((p) => p.kind === 'news')).toBe(false);
    get().restorePanel('news');
    expect(layoutState(get).panels.some((p) => p.kind === 'news')).toBe(true);
    expect(onChange).toHaveBeenCalledTimes(3);
  });
});

describe('tabsStore reference panels', () => {
  const hydrated = () => {
    const made = make();
    let n = 0;
    made.get().hydrate(defaultWorkspaceFile(() => `p${++n}`));
    made.onChange.mockClear();
    return made;
  };
  const refOf = (get: ReturnType<typeof make>['get']) => get().file.layouts[0]!.state.reference[0]!;

  it('changes the timeframe and indicators of a reference pane, leaving the coin tabs alone', () => {
    const { get, onChange } = hydrated();
    const ws = get().workspace;
    const paneId = refOf(get).pane.id;
    get().setPaneTf(paneId, '4h');
    expect(refOf(get).pane.tf).toBe('4h');
    const before = refOf(get).pane.indicators.length;
    get().addIndicator(paneId, 'rsi');
    expect(refOf(get).pane.indicators).toHaveLength(before + 1);
    const added = refOf(get).pane.indicators.at(-1)!.id;
    get().updateIndicator(paneId, added, { visible: false });
    expect(refOf(get).pane.indicators.at(-1)!.visible).toBe(false);
    get().moveIndicator(paneId, added, -1);
    get().removeIndicator(paneId, added);
    expect(refOf(get).pane.indicators).toHaveLength(before);
    expect(get().workspace).toBe(ws);
    expect(onChange).toHaveBeenCalledTimes(5);
  });

  it('sets the reference symbol', () => {
    const { get, onChange } = hydrated();
    get().setReferenceSymbol(refOf(get).panelId, 'ETHUSDT_PERP');
    expect(refOf(get).symbolId).toBe('ETHUSDT_PERP');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('does not move the reference chart when a coin is loaded or a tab opened', () => {
    const { get } = hydrated();
    const ref = refOf(get);
    get().loadCoin('SOLUSDT_PERP');
    get().openTab('XRPUSDT_PERP');
    expect(refOf(get)).toBe(ref);
  });
});

describe('2a workspace in localStorage', () => {
  it('is read once for the import', () => {
    const ws = defaultWorkspace(() => `v${Math.random()}`);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ws));
    expect(readV1Workspace(window.localStorage)).toEqual(ws);
  });

  it('gives null for nothing, for corrupt JSON and for an older or foreign shape', () => {
    expect(readV1Workspace(window.localStorage)).toBeNull();
    window.localStorage.setItem(STORAGE_KEY, '{not json');
    expect(readV1Workspace(window.localStorage)).toBeNull();
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 0, symbol: 'BTCUSDT_PERP' }));
    expect(readV1Workspace(window.localStorage)).toBeNull();
  });

  it('is removed, and neither call throws when storage is unavailable', () => {
    window.localStorage.setItem(STORAGE_KEY, '{}');
    removeV1Workspace(window.localStorage);
    expect(window.localStorage.getItem(STORAGE_KEY)).toBeNull();
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(readV1Workspace(broken)).toBeNull();
    expect(() => removeV1Workspace(broken)).not.toThrow();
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

describe('tabsStore lists', () => {
  const hydrated = () => {
    const made = make();
    let n = 0;
    made.get().hydrate(defaultWorkspaceFile(() => `p${++n}`));
    made.onChange.mockClear();
    useWatchlistStore.getState().reset();
    useWatchlistStore.getState().setSymbols(
      ['THE', 'WLD', 'BTC'].map((b) => ({ id: `${b}USDT_PERP`, exchange: 'binance' as const, base: b, quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' as const })),
    );
    return made;
  };
  const listOf = (get: ReturnType<typeof make>['get'], id: string) => get().file.lists.find((l) => l.id === id);

  it('pastes into a list and reports what was not found', () => {
    const { get, onChange } = hydrated();
    expect(get().pasteIntoList('signals', 'THE, WLD, XYZ')).toEqual({ added: 2, notFound: ['XYZ'] });
    expect(listOf(get, 'signals')!.symbols).toEqual(['THEUSDT_PERP', 'WLDUSDT_PERP']);
    expect(get().pasteIntoList('signals', 'wld')).toEqual({ added: 0, notFound: [] });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('removes a symbol and clears a list', () => {
    const { get } = hydrated();
    get().pasteIntoList('signals', 'THE WLD BTC');
    get().removeFromList('signals', 'WLDUSDT_PERP');
    expect(listOf(get, 'signals')!.symbols).toEqual(['THEUSDT_PERP', 'BTCUSDT_PERP']);
    get().clearList('signals');
    expect(listOf(get, 'signals')!.symbols).toEqual([]);
  });

  it('creates, renames and deletes a named list, returning an error sentence for a bad name', () => {
    const { get } = hydrated();
    expect(get().createList('Breakouts')).toBeNull();
    const id = get().file.activeListId;
    expect(listOf(get, id)!.name).toBe('Breakouts');
    expect(get().createList('breakouts')).toMatch(/./);
    expect(get().renameList(id, 'Longs')).toBeNull();
    expect(listOf(get, id)!.name).toBe('Longs');
    expect(get().renameList('signals', 'X')).toMatch(/Signals/);
    get().deleteList(id);
    expect(listOf(get, id)).toBeUndefined();
    expect(get().file.activeListId).toBe('futures');
  });

  it('switching the viewed list clears the temporary sort and the frozen order', () => {
    const { get } = hydrated();
    useWatchlistStore.getState().setListSort('price');
    useWatchlistStore.getState().freezeOrder(['A']);
    get().setActiveList('signals');
    expect(get().file.activeListId).toBe('signals');
    expect(useWatchlistStore.getState().listSort).toBeNull();
    expect(useWatchlistStore.getState().frozenOrder).toBeNull();
  });
});

describe('tabsStore layouts and the default template', () => {
  const hydrated = () => {
    const made = make();
    let n = 0;
    made.get().hydrate(defaultWorkspaceFile(() => `p${++n}`));
    made.onChange.mockClear();
    return made;
  };

  it('saves the layout under a new name and switches to the copy', () => {
    const { get, onChange } = hydrated();
    const first = get().file.activeLayoutId;
    expect(get().saveLayoutAs('Scalping')).toBeNull();
    expect(get().file.layouts.map((l) => l.name)).toEqual(['Default', 'Scalping']);
    expect(get().file.activeLayoutId).not.toBe(first);
    expect(get().saveLayoutAs('scalping')).toMatch(/already/);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('refuses a 41st layout with a sentence', () => {
    const { get } = hydrated();
    for (let i = 2; i <= 40; i++) expect(get().saveLayoutAs(`L${i}`)).toBeNull();
    expect(get().saveLayoutAs('L41')).toMatch(/40/);
    expect(get().file.layouts).toHaveLength(40);
  });

  it('switches layouts, measuring it like a tab switch, and shows that layout\'s tabs', () => {
    const { get } = hydrated();
    const first = get().file.activeLayoutId;
    get().saveLayoutAs('Second');
    get().openTab('ETHUSDT_PERP');
    expect(get().workspace.tabs).toHaveLength(2);
    const begin = vi.spyOn(switchTiming, 'begin');
    get().activateLayout(first);
    expect(get().workspace.tabs).toHaveLength(1);
    expect(begin).toHaveBeenCalledWith('tab', get().activeTab().symbolId, get().activeTab().panes.map((p) => p.id));
    begin.mockRestore();
  });

  it('renames a layout and deletes the active one, its neighbour taking over', () => {
    const { get } = hydrated();
    get().saveLayoutAs('Second');
    const second = get().file.activeLayoutId;
    expect(get().renameLayout(second, 'Swing')).toBeNull();
    expect(get().renameLayout(second, 'Default')).toMatch(/already/);
    get().deleteLayout(second);
    expect(get().file.layouts.map((l) => l.name)).toEqual(['Default']);
    expect(get().file.activeLayoutId).toBe(get().file.layouts[0]!.id);
    get().deleteLayout(get().file.activeLayoutId);
    expect(get().file.layouts).toHaveLength(1);
  });

  it('gives new tabs the saved panes, with new ids, until the default is reset', () => {
    const { get } = hydrated();
    get().removePane(get().activeTab().panes[3]!.id);
    get().removePane(get().activeTab().panes[2]!.id);
    get().saveTemplate();
    const saved = get().activeTab().panes;
    get().openTab('ETHUSDT_PERP');
    const opened = get().workspace.tabs.at(-1)!.panes;
    expect(opened.map((p) => p.tf)).toEqual(saved.map((p) => p.tf));
    expect(opened.map((p) => p.id).some((id) => saved.some((p) => p.id === id))).toBe(false);
    get().resetTemplate();
    expect(get().file.settings.template).toBeNull();
    get().openTab('SOLUSDT_PERP');
    expect(get().workspace.tabs.at(-1)!.panes.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d']);
  });
});

describe('tabsStore checklist', () => {
  it('setChecklist(null) goes back to the defaults; the store action triggers a save', () => {
    const made = make();
    let n = 0;
    made.get().hydrate(defaultWorkspaceFile(() => `c${++n}`));
    made.onChange.mockClear();
    expect(checklistRows(made.get().file.settings)).toEqual(defaultChecklist());
    const rows = [{ id: 'x', defId: 'trend', params: { tf: '1h' } }];
    made.get().setChecklist(rows);
    expect(made.get().file.settings.checklist).toEqual(rows);
    expect(checklistRows(made.get().file.settings)).toEqual(rows);
    expect(made.onChange).toHaveBeenCalledTimes(1);
    made.get().setChecklist(null);
    expect(made.get().file.settings).not.toHaveProperty('checklist');
    expect(checklistRows(made.get().file.settings)).toEqual(defaultChecklist());
    expect(made.onChange).toHaveBeenCalledTimes(2);
    made.get().setChecklist(null);
    expect(made.onChange).toHaveBeenCalledTimes(2);
  });
});
