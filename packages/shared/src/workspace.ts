import type { ChecklistRow } from './checklist/types';
import { defaultParams, getIndicator } from './indicators/registry';
import type { Params } from './indicators/types';
import { TIMEFRAMES, isTimeframeId, type TimeframeId } from './timeframes';

/** What the user has open: coin tabs, each with its panes and their indicators. */
export interface Workspace {
  version: 1;
  tabs: Tab[];
  activeTabId: string;
  settings: Settings;
}
export interface Tab {
  id: string;
  symbolId: string;
  panes: Pane[];
}
export interface Pane {
  id: string;
  tf: TimeframeId;
  indicators: IndicatorInstance[];
}
export interface IndicatorInstance {
  id: string;
  defId: string;
  params: Params;
  visible: boolean;
}
export type MarketFilter = 'crypto' | 'tradfi' | 'all';
export interface Settings {
  marketFilter: MarketFilter;
  /** Panes for new tabs; null = the built-in template. */
  template: Pane[] | null;
  /** The scalp checklist's rows; absent = the default rows. */
  checklist?: ChecklistRow[];
  /** The Alerts panel was added to the layouts once (a file saved before milestone 4 gets it then). */
  alertsPanelAdded?: boolean;
  /** The same for the Journal panel of milestone 6. */
  journalPanelAdded?: boolean;
}

export const LIMITS = { tabs: 40, panes: 16, indicators: 20 };
export const DEFAULT_SYMBOL = 'BTCUSDT_PERP';
/** Bars shown after a coin change, a timeframe change or a tab mount. */
export const DEFAULT_VISIBLE_BARS = 100;
/** Bars of the first load of a pane (Binance weight 2), and of the deeper load that follows. */
export const FIRST_LOAD_BARS = 499;
export const DEEP_BARS = 1000;
export const DEEPEN_AFTER_MS = 2000;
/** How many coins ahead in the stepping direction are kept warm. */
export const PRELOAD_AHEAD = 1;
/** The list order stays frozen this long after the last arrow press. */
export const ORDER_FREEZE_MS = 10_000;

type NewId = () => string;

const TEMPLATE_TFS: TimeframeId[] = ['1m', '5m', '4h', '1d'];
const TEMPLATE_INDICATORS = ['bb', 'volume', 'oi', 'rsi', 'stochrsi'];

/** Indicators whose divergence marks are switched by the pane's timeframe when they are created. */
const DIV_INDICATORS = new Set(['rsi', 'stochrsi']);
const DIV_OFF_TFS = new Set<TimeframeId>(['1m', '5m', '15m', '30m', '1h']);

/** Divergence marks are off below 4h and on from 4h up. */
export function divDefaultFor(tf: TimeframeId): boolean {
  return !DIV_OFF_TFS.has(tf);
}

function instance(defId: string, newId: NewId, tf: TimeframeId): IndicatorInstance {
  const def = getIndicator(defId);
  const params = def ? defaultParams(def) : {};
  if (DIV_INDICATORS.has(defId)) params.div = divDefaultFor(tf);
  return { id: newId(), defId, params, visible: true };
}

/**
 * Sets `div` by the pane's timeframe on RSI and Stoch RSI instances that have no true / false
 * value for it (saved before divergence marks existed). An existing value is never changed.
 * Returns the same pane when nothing changes.
 */
export function withDivDefault(pane: Pane): Pane {
  let changed = false;
  const indicators = pane.indicators.map((i) => {
    if (!DIV_INDICATORS.has(i.defId) || typeof i.params.div === 'boolean') return i;
    changed = true;
    return { ...i, params: { ...i.params, div: divDefaultFor(pane.tf) } };
  });
  return changed ? { ...pane, indicators } : pane;
}

/** One pane with the template indicators (BB, Volume, OI, RSI, Stoch RSI). */
export function templatePane(tf: TimeframeId, newId: NewId): Pane {
  return { id: newId(), tf, indicators: TEMPLATE_INDICATORS.map((defId) => instance(defId, newId, tf)) };
}

export function builtinTemplate(newId: NewId): Pane[] {
  return TEMPLATE_TFS.map((tf) => templatePane(tf, newId));
}

/** A copy of panes with new ids, so two tabs never share a pane or indicator id. */
export function clonePanes(panes: Pane[], newId: NewId): Pane[] {
  return panes.map((pane) => ({
    id: newId(),
    tf: pane.tf,
    indicators: pane.indicators.map((i) => ({ ...i, id: newId(), params: { ...i.params } })),
  }));
}

function tabFromTemplate(ws: Workspace, symbolId: string, newId: NewId): Tab {
  const template = ws.settings.template;
  const panes = template && template.length > 0 ? clonePanes(template, newId) : builtinTemplate(newId);
  return { id: newId(), symbolId, panes };
}

export function defaultWorkspace(newId: NewId): Workspace {
  const tab: Tab = { id: newId(), symbolId: DEFAULT_SYMBOL, panes: builtinTemplate(newId) };
  return { version: 1, tabs: [tab], activeTabId: tab.id, settings: { marketFilter: 'crypto', template: null } };
}

export function activeTab(ws: Workspace): Tab {
  return ws.tabs.find((t) => t.id === ws.activeTabId) ?? ws.tabs[0]!;
}

const mapActive = (ws: Workspace, fn: (tab: Tab) => Tab): Workspace => {
  const current = activeTab(ws);
  const next = fn(current);
  return next === current ? ws : { ...ws, tabs: ws.tabs.map((t) => (t === current ? next : t)) };
};

/** Changes one pane, in whichever tab holds it. Returns the same workspace when `fn` changes nothing. */
const mapPane = (ws: Workspace, paneId: string, fn: (pane: Pane) => Pane): Workspace => {
  for (const tab of ws.tabs) {
    const pane = tab.panes.find((p) => p.id === paneId);
    if (!pane) continue;
    const next = fn(pane);
    if (next === pane) return ws;
    return { ...ws, tabs: ws.tabs.map((t) => (t === tab ? { ...tab, panes: tab.panes.map((p) => (p === pane ? next : p)) } : t)) };
  }
  return ws;
};

/** Watchlist click: the active tab shows another coin; its panes, timeframes and indicators stay. */
export function loadCoin(ws: Workspace, symbolId: string): Workspace {
  return mapActive(ws, (tab) => (tab.symbolId === symbolId ? tab : { ...tab, symbolId }));
}

/** Ctrl+click: a new tab in the background, or focus on the tab that coin already has. */
export function openTab(ws: Workspace, symbolId: string, newId: NewId): Workspace {
  const existing = ws.tabs.find((t) => t.symbolId === symbolId);
  if (existing) return activateTab(ws, existing.id);
  if (ws.tabs.length >= LIMITS.tabs) return ws;
  return { ...ws, tabs: [...ws.tabs, tabFromTemplate(ws, symbolId, newId)] };
}

/** The "+" button: another tab on the active tab's coin, made active. */
export function newTab(ws: Workspace, newId: NewId): Workspace {
  if (ws.tabs.length >= LIMITS.tabs) return ws;
  const tab = tabFromTemplate(ws, activeTab(ws).symbolId, newId);
  return { ...ws, tabs: [...ws.tabs, tab], activeTabId: tab.id };
}

export function closeTab(ws: Workspace, tabId: string): Workspace {
  const index = ws.tabs.findIndex((t) => t.id === tabId);
  if (index === -1 || ws.tabs.length <= 1) return ws;
  const tabs = ws.tabs.filter((t) => t.id !== tabId);
  const activeTabId = ws.activeTabId === tabId ? (tabs[index] ?? tabs[index - 1]!).id : ws.activeTabId;
  return { ...ws, tabs, activeTabId };
}

export function activateTab(ws: Workspace, tabId: string): Workspace {
  if (ws.activeTabId === tabId || !ws.tabs.some((t) => t.id === tabId)) return ws;
  return { ...ws, activeTabId: tabId };
}

/** A new pane in the active tab: the last pane's indicators, on the next timeframe the tab does not show yet. */
export function addPane(ws: Workspace, newId: NewId): Workspace {
  return mapActive(ws, (tab) => {
    if (tab.panes.length >= LIMITS.panes) return tab;
    const last = tab.panes[tab.panes.length - 1]!;
    const used = new Set(tab.panes.map((p) => p.tf));
    const tf = TIMEFRAMES.find((t) => !used.has(t.id))?.id ?? last.tf;
    const [copy] = clonePanes([last], newId);
    return { ...tab, panes: [...tab.panes, { ...copy!, tf }] };
  });
}

export function removePane(ws: Workspace, paneId: string): Workspace {
  const tab = ws.tabs.find((t) => t.panes.some((p) => p.id === paneId));
  if (!tab || tab.panes.length <= 1) return ws;
  return { ...ws, tabs: ws.tabs.map((t) => (t === tab ? { ...tab, panes: tab.panes.filter((p) => p.id !== paneId) } : t)) };
}

/**
 * Changes to one pane, shared by the panes of coin tabs and of reference panels. Each returns the
 * same pane when nothing changes.
 */
export const paneOps = {
  setTf(pane: Pane, tf: TimeframeId): Pane {
    return pane.tf === tf ? pane : { ...pane, tf };
  },
  addIndicator(pane: Pane, defId: string, newId: NewId): Pane {
    if (!getIndicator(defId) || pane.indicators.length >= LIMITS.indicators) return pane;
    return { ...pane, indicators: [...pane.indicators, instance(defId, newId, pane.tf)] };
  },
  removeIndicator(pane: Pane, instanceId: string): Pane {
    const indicators = pane.indicators.filter((i) => i.id !== instanceId);
    return indicators.length === pane.indicators.length ? pane : { ...pane, indicators };
  },
  updateIndicator(pane: Pane, instanceId: string, patch: { params?: Params; visible?: boolean }): Pane {
    if (!pane.indicators.some((i) => i.id === instanceId)) return pane;
    return { ...pane, indicators: pane.indicators.map((i) => (i.id === instanceId ? { ...i, ...patch } : i)) };
  },
  /** Moves a sub-pane indicator one place up (-1) or down (+1) among the sub-pane indicators. */
  moveIndicator(pane: Pane, instanceId: string, dir: -1 | 1): Pane {
    const isSubPane = (i: IndicatorInstance) => getIndicator(i.defId)?.placement === 'pane';
    const from = pane.indicators.findIndex((i) => i.id === instanceId);
    if (from === -1 || !isSubPane(pane.indicators[from]!)) return pane;
    let to = from + dir;
    while (to >= 0 && to < pane.indicators.length && !isSubPane(pane.indicators[to]!)) to += dir;
    if (to < 0 || to >= pane.indicators.length) return pane;
    const indicators = [...pane.indicators];
    [indicators[from], indicators[to]] = [indicators[to]!, indicators[from]!];
    return { ...pane, indicators };
  },
};

export function setPaneTf(ws: Workspace, paneId: string, tf: TimeframeId): Workspace {
  return mapPane(ws, paneId, (pane) => paneOps.setTf(pane, tf));
}

export function addIndicator(ws: Workspace, paneId: string, defId: string, newId: NewId): Workspace {
  return mapPane(ws, paneId, (pane) => paneOps.addIndicator(pane, defId, newId));
}

export function removeIndicator(ws: Workspace, paneId: string, instanceId: string): Workspace {
  return mapPane(ws, paneId, (pane) => paneOps.removeIndicator(pane, instanceId));
}

export function updateIndicator(ws: Workspace, paneId: string, instanceId: string, patch: { params?: Params; visible?: boolean }): Workspace {
  return mapPane(ws, paneId, (pane) => paneOps.updateIndicator(pane, instanceId, patch));
}

/** Moves a sub-pane indicator one place up (-1) or down (+1) among the sub-pane indicators. */
export function moveIndicator(ws: Workspace, paneId: string, instanceId: string, dir: -1 | 1): Workspace {
  return mapPane(ws, paneId, (pane) => paneOps.moveIndicator(pane, instanceId, dir));
}

export function setMarketFilter(ws: Workspace, marketFilter: MarketFilter): Workspace {
  return ws.settings.marketFilter === marketFilter ? ws : { ...ws, settings: { ...ws.settings, marketFilter } };
}

// ---- reading a saved workspace -------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function parseParams(raw: unknown): Params {
  const out: Params = {};
  if (!isRecord(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'number' ? Number.isFinite(value) : typeof value === 'string' || typeof value === 'boolean') out[key] = value as Params[string];
  }
  return out;
}

function parsePanes(raw: unknown, seen: Set<string>): Pane[] {
  if (!Array.isArray(raw)) return [];
  const panes: Pane[] = [];
  for (const p of raw) {
    if (panes.length >= LIMITS.panes) break;
    if (!isRecord(p) || typeof p.id !== 'string' || seen.has(p.id) || typeof p.tf !== 'string' || !isTimeframeId(p.tf)) continue;
    seen.add(p.id);
    const indicators: IndicatorInstance[] = [];
    for (const i of Array.isArray(p.indicators) ? p.indicators : []) {
      if (indicators.length >= LIMITS.indicators) break;
      if (!isRecord(i) || typeof i.id !== 'string' || seen.has(i.id) || typeof i.defId !== 'string') continue;
      seen.add(i.id);
      // An unknown defId is kept: it may come from a newer version or a script that is not loaded.
      indicators.push({ id: i.id, defId: i.defId, params: parseParams(i.params), visible: i.visible !== false });
    }
    panes.push({ id: p.id, tf: p.tf, indicators });
  }
  return panes;
}

/**
 * Reads a workspace from storage or a file. Returns null when nothing usable is in it (the caller
 * then starts from the default); otherwise everything that can be kept is kept and the rest repaired.
 */
export function parseWorkspace(raw: unknown): Workspace | null {
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.tabs)) return null;
  const seen = new Set<string>();
  const tabs: Tab[] = [];
  for (const t of raw.tabs) {
    if (tabs.length >= LIMITS.tabs) break;
    if (!isRecord(t) || typeof t.id !== 'string' || seen.has(t.id) || typeof t.symbolId !== 'string' || !t.symbolId) continue;
    const panes = parsePanes(t.panes, seen);
    if (panes.length === 0) continue;
    seen.add(t.id);
    tabs.push({ id: t.id, symbolId: t.symbolId, panes });
  }
  if (tabs.length === 0) return null;
  const settings = isRecord(raw.settings) ? raw.settings : {};
  const marketFilter: MarketFilter = settings.marketFilter === 'tradfi' || settings.marketFilter === 'all' ? settings.marketFilter : 'crypto';
  const template = parsePanes(settings.template, new Set());
  return {
    version: 1,
    tabs,
    activeTabId: tabs.some((t) => t.id === raw.activeTabId) ? (raw.activeTabId as string) : tabs[0]!.id,
    settings: { marketFilter, template: template.length > 0 ? template : null },
  };
}
