import { defaultWorkspace, loadCoin, openTab, templatePane, type ReferenceRecord, type Workspace } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { LIST_WARM_COINS, buildView, hasOverviewPanel, listWindow } from './view';

function workspace(coins: string[]): Workspace {
  let n = 0;
  const newId = () => `id${++n}`;
  let ws = loadCoin(defaultWorkspace(newId), coins[0]!);
  for (const coin of coins.slice(1)) ws = openTab(ws, coin, newId);
  return ws;
}
const pairs = (list: { symbol: string; interval: string }[]) => list.map((p) => `${p.symbol.replace('USDT_PERP', '')}/${p.interval}`);

describe('buildView', () => {
  it('names the overview coin when one is set and the panel is open, and leaves the key out otherwise', () => {
    const input = { workspace: workspace(['BTCUSDT_PERP']), reference: [], preloadTarget: null, listWindow: [], recentTabIds: [] };
    expect(buildView({ ...input, overview: 'ETHUSDT_PERP', overviewOpen: true }).overview).toBe('ETHUSDT_PERP');
    expect(buildView({ ...input, overview: null, overviewOpen: true })).not.toHaveProperty('overview');
    expect(buildView(input)).not.toHaveProperty('overview');
  });

  it('names no overview coin while the Market Overview panel is closed: no depth, spot or website work', () => {
    const input = { workspace: workspace(['BTCUSDT_PERP']), reference: [], preloadTarget: null, listWindow: [], recentTabIds: [], overview: 'ETHUSDT_PERP' };
    expect(buildView({ ...input, overviewOpen: false })).not.toHaveProperty('overview');
    expect(buildView(input)).not.toHaveProperty('overview');
  });

  it('tells whether a layout has the Market Overview panel', () => {
    expect(hasOverviewPanel([{ id: 'coinTabs', kind: 'coinTabs', linkGroup: 'main' }])).toBe(false);
    expect(hasOverviewPanel([{ id: 'coinTabs', kind: 'coinTabs', linkGroup: 'main' }, { id: 'marketOverview', kind: 'marketOverview', linkGroup: 'main' }])).toBe(true);
  });

  it('shows the active tab: its panes as charts and its coin as the fast OI symbol', () => {
    const view = buildView({ workspace: workspace(['BTCUSDT_PERP']), reference: [], preloadTarget: null, listWindow: [], recentTabIds: [] });
    expect(view.type).toBe('view');
    expect(pairs(view.charts)).toEqual(['BTC/1m', 'BTC/5m', 'BTC/4h', 'BTC/1d']);
    expect(view.fast).toEqual(['BTCUSDT_PERP']);
    expect(view.preload).toEqual([]);
  });

  it('keeps warm the pre-load target first, on the active tab\'s timeframes, then inactive tabs by recency', () => {
    const ws = workspace(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    const [btc, eth, sol] = ws.tabs.map((t) => t.id) as [string, string, string];
    const view = buildView({ workspace: ws, reference: [], preloadTarget: 'WLDUSDT_PERP', listWindow: [], recentTabIds: [btc, sol, eth] });
    expect(pairs(view.preload)).toEqual(['WLD/1m', 'WLD/5m', 'WLD/4h', 'WLD/1d', 'SOL/1m', 'SOL/5m', 'SOL/4h', 'SOL/1d', 'ETH/1m', 'ETH/5m', 'ETH/4h', 'ETH/1d']);
  });

  it('names no pair twice and nothing that is already a chart', () => {
    const ws = workspace(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    const view = buildView({ workspace: ws, reference: [], preloadTarget: 'ETHUSDT_PERP', listWindow: [], recentTabIds: ws.tabs.map((t) => t.id) });
    expect(pairs(view.preload)).toEqual(['ETH/1m', 'ETH/5m', 'ETH/4h', 'ETH/1d']);
    expect(buildView({ workspace: ws, reference: [], preloadTarget: 'BTCUSDT_PERP', listWindow: [], recentTabIds: [] }).preload.some((p) => p.symbol === 'BTCUSDT_PERP')).toBe(false);
  });

  it('includes inactive tabs even when the recency list does not know them', () => {
    const ws = workspace(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    expect(pairs(buildView({ workspace: ws, reference: [], preloadTarget: null, listWindow: [], recentTabIds: [] }).preload)).toEqual(['ETH/1m', 'ETH/5m', 'ETH/4h', 'ETH/1d']);
  });

  it('cuts the list at 200, from the least important end', () => {
    const coins = Array.from({ length: 40 }, (_, i) => `C${i}USDT_PERP`);
    let n = 0;
    const newId = () => `x${++n}`;
    let ws = loadCoin(defaultWorkspace(newId), coins[0]!);
    for (const coin of coins.slice(1)) ws = openTab(ws, coin, newId);
    // 39 inactive tabs x 4 panes = 156; make it overflow with more panes per tab.
    ws = { ...ws, tabs: ws.tabs.map((t) => ({ ...t, panes: [...t.panes, { ...t.panes[0]!, id: newId(), tf: '15m' as const }, { ...t.panes[0]!, id: newId(), tf: '1h' as const }] })) };
    const view = buildView({ workspace: ws, reference: [], preloadTarget: 'NEXTUSDT_PERP', listWindow: [], recentTabIds: ws.tabs.map((t) => t.id) });
    expect(view.preload).toHaveLength(200);
    expect(view.preload[0]!.symbol).toBe('NEXTUSDT_PERP');
    expect(view.preload.at(-1)!.symbol).not.toBe('C39USDT_PERP');
  });

  describe('with reference panels', () => {
    let n = 0;
    const ref = (symbolId: string, tf: '1d' | '4h' = '1d'): ReferenceRecord => ({ panelId: `ref-${++n}`, symbolId, pane: templatePane(tf, () => `r${++n}`) });
    const view = (ws: Workspace, reference: ReferenceRecord[]) => buildView({ workspace: ws, reference, preloadTarget: null, listWindow: [], recentTabIds: [] });

    it('adds the reference pane to the charts and its symbol to the fast symbols', () => {
      const v = view(workspace(['ETHUSDT_PERP']), [ref('BTCUSDT_PERP')]);
      expect(pairs(v.charts)).toEqual(['ETH/1m', 'ETH/5m', 'ETH/4h', 'ETH/1d', 'BTC/1d']);
      expect(v.fast).toEqual(['ETHUSDT_PERP', 'BTCUSDT_PERP']);
    });

    it('takes three reference panels, the active coin first in fast', () => {
      const v = view(workspace(['ETHUSDT_PERP']), [ref('BTCUSDT_PERP'), ref('SOLUSDT_PERP', '4h'), ref('XRPUSDT_PERP')]);
      expect(pairs(v.charts)).toEqual(['ETH/1m', 'ETH/5m', 'ETH/4h', 'ETH/1d', 'BTC/1d', 'SOL/4h', 'XRP/1d']);
      expect(v.fast).toEqual(['ETHUSDT_PERP', 'BTCUSDT_PERP', 'SOLUSDT_PERP', 'XRPUSDT_PERP']);
    });

    it('names a pair and a symbol once when the reference shows the active coin', () => {
      const v = view(workspace(['BTCUSDT_PERP']), [ref('BTCUSDT_PERP'), ref('BTCUSDT_PERP', '4h')]);
      expect(pairs(v.charts)).toEqual(['BTC/1m', 'BTC/5m', 'BTC/4h', 'BTC/1d']);
      expect(v.fast).toEqual(['BTCUSDT_PERP']);
    });

    it('names the reference symbols that are not the active coin', () => {
      expect(view(workspace(['ETHUSDT_PERP']), [ref('BTCUSDT_PERP'), ref('BTCUSDT_PERP', '4h'), ref('SOLUSDT_PERP')]).reference).toEqual(['BTCUSDT_PERP', 'SOLUSDT_PERP']);
      expect(view(workspace(['BTCUSDT_PERP']), [ref('BTCUSDT_PERP')]).reference).toEqual([]);
    });

    it('keeps at most four fast symbols', () => {
      const v = view(workspace(['ETHUSDT_PERP']), [ref('BTCUSDT_PERP'), ref('SOLUSDT_PERP'), ref('XRPUSDT_PERP'), ref('DOGEUSDT_PERP')]);
      expect(v.fast).toEqual(['ETHUSDT_PERP', 'BTCUSDT_PERP', 'SOLUSDT_PERP', 'XRPUSDT_PERP']);
    });
  });
});

describe('listWindow', () => {
  const list = Array.from({ length: 50 }, (_, i) => `C${i}`);
  it('takes the next 30 coins after the active one', () => {
    expect(LIST_WARM_COINS).toBe(30);
    expect(listWindow(list, 'C10')).toEqual(list.slice(11, 41));
  });
  it('takes fewer near the end of the list', () => {
    expect(listWindow(list, 'C45')).toEqual(['C46', 'C47', 'C48', 'C49']);
    expect(listWindow(list, 'C49')).toEqual([]);
  });
  it('starts at the top when the active coin is not in the list', () => {
    expect(listWindow(list, 'BTC')).toEqual(list.slice(0, 30));
  });
  it('is empty for an empty list', () => {
    expect(listWindow([], 'BTC')).toEqual([]);
  });
});

describe('buildView with a list window', () => {
  it('warms the pre-load target, then the list window, then the inactive tabs', () => {
    const ws = workspace(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    const active = { ...ws, activeTabId: ws.tabs[0]!.id };
    const view = buildView({ workspace: active, reference: [], preloadTarget: 'WLDUSDT_PERP', listWindow: ['WLDUSDT_PERP', 'SOLUSDT_PERP'], recentTabIds: [] });
    expect(pairs(view.preload)).toEqual(['WLD/1m', 'WLD/5m', 'WLD/4h', 'WLD/1d', 'SOL/1m', 'SOL/5m', 'SOL/4h', 'SOL/1d', 'ETH/1m', 'ETH/5m', 'ETH/4h', 'ETH/1d']);
  });

  it('cuts at 200 from the end: inactive tabs go first, then the far end of the window', () => {
    const ws = workspace(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    const active = { ...ws, activeTabId: ws.tabs[0]!.id };
    const coins = Array.from({ length: 60 }, (_, i) => `W${i}USDT_PERP`);
    const view = buildView({ workspace: active, reference: [], preloadTarget: null, listWindow: coins, recentTabIds: [] });
    expect(view.preload).toHaveLength(200);
    expect(view.preload[0]!.symbol).toBe('W0USDT_PERP');
    expect(view.preload.at(-1)!.symbol).toBe('W49USDT_PERP');
    expect(view.preload.some((p) => p.symbol === 'ETHUSDT_PERP')).toBe(false);
  });
});
