import { describe, expect, it } from 'vitest';
import {
  LIMITS,
  activateTab,
  addIndicator,
  addPane,
  builtinTemplate,
  closeTab,
  defaultWorkspace,
  loadCoin,
  moveIndicator,
  newTab,
  openTab,
  paneOps,
  parseWorkspace,
  templatePane,
  removeIndicator,
  removePane,
  setMarketFilter,
  setPaneTf,
  updateIndicator,
  divDefaultFor,
  withDivDefault,
  type Pane,
  type Workspace,
} from './workspace';
import { TIMEFRAMES } from './timeframes';

function ids() {
  let n = 0;
  return () => `id${++n}`;
}
const fresh = () => {
  const newId = ids();
  return { ws: defaultWorkspace(newId), newId };
};
const active = (ws: Workspace) => ws.tabs.find((t) => t.id === ws.activeTabId)!;
const defs = (ws: Workspace, pane = 0) => active(ws).panes[pane]!.indicators.map((i) => i.defId);

describe('template and default workspace', () => {
  it('has four panes, 1m / 5m / 4h / 1d, each with BB, Volume, OI, RSI and Stoch RSI', () => {
    const panes = builtinTemplate(ids());
    expect(panes.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d']);
    for (const pane of panes) {
      expect(pane.indicators.map((i) => [i.defId, i.visible])).toEqual([['bb', true], ['volume', true], ['oi', true], ['rsi', true], ['stochrsi', true]]);
    }
    expect(panes[0]!.indicators[0]!.params).toEqual({ length: 20, mult: 2, source: 'close' });
    expect(panes[0]!.indicators[4]!.params).toMatchObject({ rsiLength: 14, stochLength: 14, k: 3, d: 3 });
    const all = panes.flatMap((p) => [p.id, ...p.indicators.map((i) => i.id)]);
    expect(new Set(all).size).toBe(all.length);
  });

  it('starts with one BTC tab, Crypto filter and no custom template', () => {
    const { ws } = fresh();
    expect(ws.version).toBe(1);
    expect(ws.tabs).toHaveLength(1);
    expect(active(ws).symbolId).toBe('BTCUSDT_PERP');
    expect(ws.settings).toEqual({ marketFilter: 'crypto', template: null });
  });
});

describe('coins and tabs', () => {
  it('loadCoin changes the coin of the active tab and keeps its panes', () => {
    const { ws } = fresh();
    const next = loadCoin(ws, 'ETHUSDT_PERP');
    expect(active(next).symbolId).toBe('ETHUSDT_PERP');
    expect(active(next).panes).toBe(active(ws).panes);
    expect(loadCoin(next, 'ETHUSDT_PERP')).toBe(next);
  });

  it('openTab adds a tab from the template in the background', () => {
    const { ws, newId } = fresh();
    const next = openTab(ws, 'ETHUSDT_PERP', newId);
    expect(next.tabs.map((t) => t.symbolId)).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
    expect(next.activeTabId).toBe(ws.activeTabId);
    expect(next.tabs[1]!.panes.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d']);
    expect(next.tabs[1]!.panes[0]!.id).not.toBe(ws.tabs[0]!.panes[0]!.id);
  });

  it('openTab focuses the existing tab of a coin instead of adding a second one', () => {
    const { ws, newId } = fresh();
    const two = openTab(ws, 'ETHUSDT_PERP', newId);
    const again = openTab(two, 'ETHUSDT_PERP', newId);
    expect(again.tabs).toHaveLength(2);
    expect(again.activeTabId).toBe(two.tabs[1]!.id);
  });

  it('uses the user template for new tabs when one is set', () => {
    const { ws, newId } = fresh();
    const custom: Workspace = { ...ws, settings: { ...ws.settings, template: [{ id: 'x', tf: '15m', indicators: [] }] } };
    const next = openTab(custom, 'ETHUSDT_PERP', newId);
    expect(next.tabs[1]!.panes.map((p) => p.tf)).toEqual(['15m']);
    expect(next.tabs[1]!.panes[0]!.id).not.toBe('x');
  });

  it('newTab opens the active coin in a new, active tab', () => {
    const { ws, newId } = fresh();
    const next = newTab(loadCoin(ws, 'SOLUSDT_PERP'), newId);
    expect(next.tabs.map((t) => t.symbolId)).toEqual(['SOLUSDT_PERP', 'SOLUSDT_PERP']);
    expect(next.activeTabId).toBe(next.tabs[1]!.id);
  });

  it('refuses a 41st tab', () => {
    let { ws, newId } = fresh();
    for (let i = 0; i < 60; i++) ws = openTab(ws, `C${i}USDT_PERP`, newId);
    expect(ws.tabs).toHaveLength(LIMITS.tabs);
    expect(newTab(ws, newId)).toBe(ws);
  });

  it('closing the active tab activates its right neighbour, or the left one at the end', () => {
    let { ws, newId } = fresh();
    ws = openTab(openTab(ws, 'ETHUSDT_PERP', newId), 'SOLUSDT_PERP', newId);
    const [btc, eth, sol] = ws.tabs.map((t) => t.id) as [string, string, string];
    expect(closeTab(activateTab(ws, eth), eth).activeTabId).toBe(sol);
    expect(closeTab(activateTab(ws, sol), sol).activeTabId).toBe(eth);
    const background = closeTab(ws, eth);
    expect(background.activeTabId).toBe(btc);
    expect(background.tabs.map((t) => t.id)).toEqual([btc, sol]);
  });

  it('never closes the last tab, and ignores unknown tab ids', () => {
    const { ws } = fresh();
    expect(closeTab(ws, ws.activeTabId)).toBe(ws);
    expect(closeTab(ws, 'nope')).toBe(ws);
    expect(activateTab(ws, 'nope')).toBe(ws);
  });
});

describe('panes', () => {
  it('addPane copies the last pane\'s indicators and takes the next unused timeframe', () => {
    const { ws, newId } = fresh();
    const next = addPane(ws, newId);
    const panes = active(next).panes;
    expect(panes.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d', '15m']);
    expect(panes[4]!.indicators.map((i) => i.defId)).toEqual(panes[3]!.indicators.map((i) => i.defId));
    expect(panes[4]!.indicators[0]!.id).not.toBe(panes[3]!.indicators[0]!.id);
  });

  it('repeats the last timeframe once all nine are used, and stops at 16 panes', () => {
    let { ws, newId } = fresh();
    for (let i = 0; i < 5; i++) ws = addPane(ws, newId);
    expect(active(ws).panes.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d', '15m', '30m', '1h', '1w', '1mo']);
    ws = addPane(ws, newId);
    expect(active(ws).panes.at(-1)!.tf).toBe('1mo');
    for (let i = 0; i < 20; i++) ws = addPane(ws, newId);
    expect(active(ws).panes).toHaveLength(LIMITS.panes);
    expect(addPane(ws, newId)).toBe(ws);
  });

  it('removes a pane but never the last one, and changes a pane\'s timeframe', () => {
    let { ws } = fresh();
    const [first, second] = active(ws).panes;
    ws = removePane(ws, first!.id);
    expect(active(ws).panes.map((p) => p.tf)).toEqual(['5m', '4h', '1d']);
    ws = setPaneTf(ws, second!.id, '1h');
    expect(active(ws).panes[0]!.tf).toBe('1h');
    for (const pane of [...active(ws).panes]) ws = removePane(ws, pane.id);
    expect(active(ws).panes).toHaveLength(1);
  });
});

describe('indicators', () => {
  it('adds an instance with default params; the same definition may be added twice', () => {
    let { ws, newId } = fresh();
    const pane = active(ws).panes[0]!.id;
    ws = addIndicator(addIndicator(ws, pane, 'ema', newId), pane, 'ema', newId);
    expect(defs(ws)).toEqual(['bb', 'volume', 'oi', 'rsi', 'stochrsi', 'ema', 'ema']);
    expect(active(ws).panes[0]!.indicators.at(-1)).toMatchObject({ params: { length: 50, source: 'close' }, visible: true });
    expect(defs(ws, 1)).toHaveLength(5);
  });

  it('refuses a 21st indicator and an unknown definition', () => {
    let { ws, newId } = fresh();
    const pane = active(ws).panes[0]!.id;
    for (let i = 0; i < 30; i++) ws = addIndicator(ws, pane, 'ema', newId);
    expect(defs(ws)).toHaveLength(LIMITS.indicators);
    expect(addIndicator(ws, pane, 'ema', newId)).toBe(ws);
    const { ws: clean } = fresh();
    expect(addIndicator(clean, pane, 'nope', newId)).toBe(clean);
  });

  it('updates params and visibility, and removes', () => {
    let { ws } = fresh();
    const pane = active(ws).panes[0]!;
    const bb = pane.indicators[0]!;
    ws = updateIndicator(ws, pane.id, bb.id, { params: { length: 50, mult: 2.5, source: 'hl2' } });
    ws = updateIndicator(ws, pane.id, bb.id, { visible: false });
    expect(active(ws).panes[0]!.indicators[0]).toEqual({ ...bb, params: { length: 50, mult: 2.5, source: 'hl2' }, visible: false });
    ws = removeIndicator(ws, pane.id, bb.id);
    expect(defs(ws)).toEqual(['volume', 'oi', 'rsi', 'stochrsi']);
  });

  it('moves a sub-pane indicator up and down among the sub-pane indicators only', () => {
    let { ws, newId } = fresh();
    const pane = active(ws).panes[0]!;
    ws = addIndicator(ws, pane.id, 'ema', newId); // an overlay at the end
    const rsi = pane.indicators[3]!.id;
    ws = moveIndicator(ws, pane.id, rsi, -1);
    expect(defs(ws)).toEqual(['bb', 'volume', 'rsi', 'oi', 'stochrsi', 'ema']);
    ws = moveIndicator(moveIndicator(ws, pane.id, rsi, 1), pane.id, rsi, 1);
    expect(defs(ws)).toEqual(['bb', 'volume', 'oi', 'stochrsi', 'rsi', 'ema']);
    expect(moveIndicator(ws, pane.id, rsi, 1)).toBe(ws); // already the last sub-pane
    const volume = pane.indicators[1]!.id;
    expect(moveIndicator(ws, pane.id, volume, -1)).toBe(ws); // already the first: BB is an overlay
  });
});

describe('settings', () => {
  it('sets the market filter', () => {
    const { ws } = fresh();
    expect(setMarketFilter(ws, 'tradfi').settings.marketFilter).toBe('tradfi');
    expect(setMarketFilter(ws, 'crypto')).toBe(ws);
  });
});

describe('parseWorkspace', () => {
  it('accepts what the app saved', () => {
    const { ws, newId } = fresh();
    const saved = JSON.parse(JSON.stringify(openTab(ws, 'ETHUSDT_PERP', newId)));
    expect(parseWorkspace(saved)).toEqual(saved);
  });

  it.each([null, undefined, 'text', 42, [], {}, { version: 2, tabs: [] }, { version: 1, tabs: [] }, { version: 1, tabs: 'x' }])('gives null for %j', (raw) => {
    expect(parseWorkspace(raw)).toBeNull();
  });

  it('drops tabs and panes it cannot use and gives null when nothing is left', () => {
    const { ws } = fresh();
    const tab = JSON.parse(JSON.stringify(ws.tabs[0]));
    expect(parseWorkspace({ ...ws, tabs: [{ ...tab, panes: [] }] })).toBeNull();
    expect(parseWorkspace({ ...ws, tabs: [{ id: 't', symbolId: 5, panes: tab.panes }] })).toBeNull();
    const mixed = parseWorkspace({ ...ws, tabs: [{ ...tab, id: 'bad', panes: [{ id: 'p', tf: '2h', indicators: [] }] }, tab] });
    expect(mixed!.tabs.map((t) => t.id)).toEqual([tab.id]);
  });

  it('keeps an indicator it does not know, so a later version can still show it', () => {
    const { ws } = fresh();
    const raw = JSON.parse(JSON.stringify(ws));
    raw.tabs[0].panes[0].indicators.push({ id: 'z', defId: 'my-script', params: { a: 1, b: 'x', c: true, d: null, e: [1] }, visible: true });
    const parsed = parseWorkspace(raw)!;
    expect(parsed.tabs[0]!.panes[0]!.indicators.at(-1)).toEqual({ id: 'z', defId: 'my-script', params: { a: 1, b: 'x', c: true }, visible: true });
  });

  it('repairs what it can: active tab, settings, limits, duplicate ids', () => {
    const { ws } = fresh();
    const raw = JSON.parse(JSON.stringify(ws));
    raw.activeTabId = 'gone';
    raw.settings = { marketFilter: 'everything', template: 'nope' };
    raw.tabs.push({ ...raw.tabs[0] }); // the same id twice
    const parsed = parseWorkspace(raw)!;
    expect(parsed.activeTabId).toBe(ws.tabs[0]!.id);
    expect(parsed.settings).toEqual({ marketFilter: 'crypto', template: null });
    expect(parsed.tabs).toHaveLength(1);
    expect(parseWorkspace({ ...raw, settings: undefined })!.settings).toEqual({ marketFilter: 'crypto', template: null });
    const many = parseWorkspace({ ...raw, tabs: Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, symbolId: 'BTCUSDT_PERP', panes: [{ id: `p${i}`, tf: '1m', indicators: [] }] })), activeTabId: 't45' })!;
    expect(many.tabs).toHaveLength(LIMITS.tabs);
    expect(many.activeTabId).toBe('t0');
  });
});

describe('paneOps and templatePane', () => {
  it('are exported for reference panes and return the same pane when nothing changes', () => {
    const newId = ids();
    const pane = templatePane('1d', newId);
    expect(pane.tf).toBe('1d');
    expect(pane.indicators.map((i) => i.defId)).toEqual(['bb', 'volume', 'oi', 'rsi', 'stochrsi']);
    expect(paneOps.setTf(pane, '1d')).toBe(pane);
    expect(paneOps.setTf(pane, '4h').tf).toBe('4h');
    expect(paneOps.addIndicator(pane, 'no-such-indicator', newId)).toBe(pane);
    expect(paneOps.addIndicator(pane, 'ema', newId).indicators.at(-1)!.defId).toBe('ema');
    expect(paneOps.removeIndicator(pane, 'missing')).toBe(pane);
    expect(paneOps.removeIndicator(pane, pane.indicators[0]!.id).indicators).toHaveLength(4);
    expect(paneOps.updateIndicator(pane, 'missing', { visible: false })).toBe(pane);
    expect(paneOps.updateIndicator(pane, pane.indicators[1]!.id, { visible: false }).indicators[1]!.visible).toBe(false);
    expect(paneOps.moveIndicator(pane, pane.indicators[0]!.id, 1)).toBe(pane); // an overlay does not move
    expect(paneOps.moveIndicator(pane, pane.indicators[1]!.id, 1).indicators.map((i) => i.defId)).toEqual(['bb', 'oi', 'volume', 'rsi', 'stochrsi']);
  });
});

describe('divergence defaults per pane', () => {
  const div = (pane: { indicators: { defId: string; params: Record<string, unknown> }[] }, defId: string) => pane.indicators.find((i) => i.defId === defId)!.params.div;

  it('divDefaultFor: off below 4h, on from 4h up', () => {
    expect(TIMEFRAMES.map((t) => [t.id, divDefaultFor(t.id)])).toEqual([
      ['1m', false], ['5m', false], ['15m', false], ['30m', false], ['1h', false], ['4h', true], ['1d', true], ['1w', true], ['1mo', true],
    ]);
  });

  it('built-in template: marks off on the 1m and 5m panes, on for 4h and D', () => {
    const panes = builtinTemplate(ids());
    expect(panes.map((p) => div(p, 'rsi'))).toEqual([false, false, true, true]);
    expect(panes.map((p) => div(p, 'stochrsi'))).toEqual([false, false, true, true]);
    expect(panes[0]!.indicators.find((i) => i.defId === 'bb')!.params).not.toHaveProperty('div');
  });

  it('adding RSI from the menu follows the pane timeframe', () => {
    const newId = ids();
    expect(div(paneOps.addIndicator({ id: 'p', tf: '15m', indicators: [] }, 'rsi', newId), 'rsi')).toBe(false);
    expect(div(paneOps.addIndicator({ id: 'p', tf: '1w', indicators: [] }, 'stochrsi', newId), 'stochrsi')).toBe(true);
  });

  it('changing a pane timeframe does not change div', () => {
    let { ws } = fresh();
    const pane = active(ws).panes[0]!;
    ws = setPaneTf(ws, pane.id, '1d');
    expect(div(active(ws).panes[0]!, 'rsi')).toBe(false);
  });

  it('withDivDefault fills only rsi and stochrsi without a boolean div, and keeps the same pane otherwise', () => {
    const pane: Pane = {
      id: 'p',
      tf: '4h',
      indicators: [
        { id: 'a', defId: 'rsi', params: { length: 14 }, visible: true },
        { id: 'b', defId: 'stochrsi', params: { div: false }, visible: true },
        { id: 'c', defId: 'ema', params: { length: 50 }, visible: true },
        { id: 'd', defId: 'future-thing', params: {}, visible: true },
      ],
    };
    const filled = withDivDefault(pane);
    expect(filled.indicators.map((i) => i.params.div)).toEqual([true, false, undefined, undefined]);
    expect(withDivDefault(filled)).toBe(filled);
  });
});
