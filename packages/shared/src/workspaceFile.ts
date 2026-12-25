import type { ChecklistRow } from './checklist/types';
import type { Params } from './indicators/types';
import { FUTURES_LIST_ID, SIGNALS_LIST_ID, type SymbolList } from './lists';
import { isTimeframeId } from './timeframes';
import {
  DEFAULT_SYMBOL,
  LIMITS,
  clonePanes,
  defaultWorkspace,
  templatePane,
  withDivDefault,
  type IndicatorInstance,
  type MarketFilter,
  type Pane,
  type Settings,
  type Tab,
  type Workspace,
} from './workspace';

// The saved unit of Milestone 2b: named layouts (dock arrangement, coin tabs, reference panels)
// plus the global lists and settings. The 2a `Workspace` stays as the view of the active layout,
// so the tab and pane actions of workspace.ts work on it unchanged.

export type PanelKind = 'coinTabs' | 'reference' | 'lists' | 'marketOverview' | 'news' | 'alerts' | 'journal';
export interface PanelRecord {
  id: string;
  kind: PanelKind;
  linkGroup: string | null;
}
export interface ReferenceRecord {
  panelId: string;
  symbolId: string;
  pane: Pane;
}
export interface LayoutState {
  /** The dock library's own arrangement; null = the browser builds the default one. */
  dock: unknown | null;
  panels: PanelRecord[];
  tabs: Tab[];
  activeTabId: string;
  reference: ReferenceRecord[];
}
export interface Layout {
  id: string;
  name: string;
  state: LayoutState;
}
export interface WorkspaceFile {
  version: 2;
  /** Increases on every save. */
  rev: number;
  layouts: Layout[];
  activeLayoutId: string;
  lists: SymbolList[];
  /** 'futures' or a list id. */
  activeListId: string;
  settings: Settings;
}

/**
 * Largest file as compact UTF-8 JSON. The count limits alone allow files of many megabytes; this
 * keeps every file the validator accepts (an import too) well under the server's 1 MiB body
 * limit, whatever its rev, so an accepted file can always be saved.
 */
export const WORKSPACE_MAX_BYTES = 1_000_000;
/** Rows a saved checklist keeps; more are cut. */
export const CHECKLIST_MAX_ROWS = 30;
export const FILE_LIMITS = { layouts: 40, referencePanels: 3, lists: 100, listSymbols: 2000, nameLength: 40 };
/** Panels of which a layout has at most one. Reference panels are 'ref-<id>'. */
export const PANEL_IDS = { coinTabs: 'coinTabs', lists: 'lists', marketOverview: 'marketOverview', news: 'news', alerts: 'alerts', journal: 'journal' } as const;
const ID_LENGTH = 64;
const MAIN_GROUP = 'main';
const REFERENCE_TF = '1d';

type NewId = () => string;

// ---- default and the view of the active layout ---------------------------------------------

function referencePanel(newId: NewId): { panel: PanelRecord; record: ReferenceRecord } {
  const id = `ref-${newId()}`;
  return { panel: { id, kind: 'reference', linkGroup: null }, record: { panelId: id, symbolId: DEFAULT_SYMBOL, pane: templatePane(REFERENCE_TF, newId) } };
}

function defaultLayoutState(ws: Workspace, newId: NewId): LayoutState {
  const ref = referencePanel(newId);
  return {
    dock: null,
    panels: [
      { id: PANEL_IDS.coinTabs, kind: 'coinTabs', linkGroup: MAIN_GROUP },
      { id: PANEL_IDS.lists, kind: 'lists', linkGroup: MAIN_GROUP },
      { id: PANEL_IDS.marketOverview, kind: 'marketOverview', linkGroup: null },
      { id: PANEL_IDS.news, kind: 'news', linkGroup: null },
      ref.panel,
    ],
    tabs: ws.tabs,
    activeTabId: ws.activeTabId,
    reference: [ref.record],
  };
}

/** The workspace of a 2a browser, carried into the default file. */
export function fromV1(ws: Workspace, newId: NewId): WorkspaceFile {
  const layout: Layout = { id: newId(), name: 'Default', state: defaultLayoutState(ws, newId) };
  return fillNewPanels(fillDivergenceDefaults({
    version: 2,
    rev: 0,
    layouts: [layout],
    activeLayoutId: layout.id,
    lists: [{ id: SIGNALS_LIST_ID, name: 'Signals', symbols: [] }],
    activeListId: FUTURES_LIST_ID,
    settings: ws.settings,
  }));
}

/**
 * Milestone 4 brought the Alerts panel. A file saved before it gets one in every layout, once:
 * `settings.alertsPanelAdded` then records it, so a panel the user closed stays closed. Returns the
 * same file when nothing changes.
 */
export function fillAlertsPanel(file: WorkspaceFile): WorkspaceFile {
  return addPanelOnce(file, 'alerts', 'alertsPanelAdded');
}

/** The Journal panel of milestone 6, added the same way. */
export function fillJournalPanel(file: WorkspaceFile): WorkspaceFile {
  return addPanelOnce(file, 'journal', 'journalPanelAdded');
}

const fillNewPanels = (file: WorkspaceFile) => fillJournalPanel(fillAlertsPanel(file));

function addPanelOnce(file: WorkspaceFile, kind: 'alerts' | 'journal', flag: 'alertsPanelAdded' | 'journalPanelAdded'): WorkspaceFile {
  if (file.settings[flag] === true) return file;
  const layouts = file.layouts.map((layout) =>
    layout.state.panels.some((p) => p.kind === kind) ? layout : { ...layout, state: { ...layout.state, panels: [...layout.state.panels, { id: PANEL_IDS[kind], kind, linkGroup: null }] } },
  );
  return { ...file, layouts, settings: { ...file.settings, [flag]: true } };
}

const sameIfUnchanged = <T>(before: T[], after: T[]): T[] => (after.every((v, i) => v === before[i]) ? before : after);

/**
 * Files saved before divergence marks have no `div` on their RSI and Stoch RSI instances: each gets
 * it from its pane's timeframe (tabs, reference panels, the saved template). Values already set are
 * kept. Returns the same file when nothing changes.
 */
export function fillDivergenceDefaults(file: WorkspaceFile): WorkspaceFile {
  const layouts = sameIfUnchanged(
    file.layouts,
    file.layouts.map((layout) => {
      const { state } = layout;
      const tabs = sameIfUnchanged(
        state.tabs,
        state.tabs.map((tab) => {
          const panes = sameIfUnchanged(tab.panes, tab.panes.map(withDivDefault));
          return panes === tab.panes ? tab : { ...tab, panes };
        }),
      );
      const reference = sameIfUnchanged(
        state.reference,
        state.reference.map((r) => {
          const pane = withDivDefault(r.pane);
          return pane === r.pane ? r : { ...r, pane };
        }),
      );
      return tabs === state.tabs && reference === state.reference ? layout : { ...layout, state: { ...state, tabs, reference } };
    }),
  );
  const template = file.settings.template && sameIfUnchanged(file.settings.template, file.settings.template.map(withDivDefault));
  if (layouts === file.layouts && template === file.settings.template) return file;
  return { ...file, layouts, settings: { ...file.settings, template } };
}

export function defaultWorkspaceFile(newId: NewId): WorkspaceFile {
  return fromV1(defaultWorkspace(newId), newId);
}

export function activeLayout(file: WorkspaceFile): Layout {
  return file.layouts.find((l) => l.id === file.activeLayoutId) ?? file.layouts[0]!;
}

/** The active layout's tabs and the global settings, as the 2a workspace the tab actions work on. */
export function workspaceOf(file: WorkspaceFile): Workspace {
  const { state } = activeLayout(file);
  return { version: 1, tabs: state.tabs, activeTabId: state.activeTabId, settings: file.settings };
}

const mapActiveLayout = (file: WorkspaceFile, fn: (state: LayoutState) => LayoutState): WorkspaceFile => {
  const layout = activeLayout(file);
  const state = fn(layout.state);
  return state === layout.state ? file : { ...file, layouts: file.layouts.map((l) => (l === layout ? { ...layout, state } : l)) };
};

/** Applies a 2a workspace action. Returns the same file when `fn` returns the same workspace. */
export function withWorkspace(file: WorkspaceFile, fn: (ws: Workspace) => Workspace): WorkspaceFile {
  const ws = workspaceOf(file);
  const next = fn(ws);
  if (next === ws) return file;
  const withLayout = mapActiveLayout(file, (state) => (state.tabs === next.tabs && state.activeTabId === next.activeTabId ? state : { ...state, tabs: next.tabs, activeTabId: next.activeTabId }));
  return next.settings === file.settings ? withLayout : { ...withLayout, settings: next.settings };
}

// ---- names ---------------------------------------------------------------------------------

/**
 * Layout and list names: trimmed, 1–40 characters, unique ignoring case. Returns a sentence fit to
 * show, or null when the name is fine.
 */
export function nameError(name: string, taken: string[], what: 'layout' | 'list'): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > FILE_LIMITS.nameLength) return `A ${what} name needs 1 to ${FILE_LIMITS.nameLength} characters.`;
  const lower = trimmed.toLowerCase();
  if (taken.some((t) => t.trim().toLowerCase() === lower)) return `There is already a ${what} called “${trimmed}”.`;
  return null;
}

// ---- layout actions ------------------------------------------------------------------------

export function activateLayout(file: WorkspaceFile, layoutId: string): WorkspaceFile {
  if (file.activeLayoutId === layoutId || !file.layouts.some((l) => l.id === layoutId)) return file;
  return { ...file, activeLayoutId: layoutId };
}

/** Copies the active layout under a new name and makes the copy active. */
export function saveLayoutAs(file: WorkspaceFile, name: string, newId: NewId): WorkspaceFile | { error: string } {
  if (file.layouts.length >= FILE_LIMITS.layouts) return { error: `There can be at most ${FILE_LIMITS.layouts} layouts.` };
  const error = nameError(name, file.layouts.map((l) => l.name), 'layout');
  if (error) return { error };
  // Ids only need to be unique inside a layout, so the copy keeps them. Every change is made by
  // copying what it touches, so the two layouts never affect each other.
  const copy: Layout = { id: newId(), name: name.trim(), state: activeLayout(file).state };
  return { ...file, layouts: [...file.layouts, copy], activeLayoutId: copy.id };
}

export function renameLayout(file: WorkspaceFile, layoutId: string, name: string): WorkspaceFile | { error: string } {
  const layout = file.layouts.find((l) => l.id === layoutId);
  if (!layout) return file;
  const error = nameError(name, file.layouts.filter((l) => l !== layout).map((l) => l.name), 'layout');
  if (error) return { error };
  const trimmed = name.trim();
  if (trimmed === layout.name) return file;
  return { ...file, layouts: file.layouts.map((l) => (l === layout ? { ...l, name: trimmed } : l)) };
}

/** Not the last layout. When the active one goes, its neighbour (the next, else the previous) becomes active. */
export function deleteLayout(file: WorkspaceFile, layoutId: string): WorkspaceFile {
  const index = file.layouts.findIndex((l) => l.id === layoutId);
  if (index === -1 || file.layouts.length <= 1) return file;
  const layouts = file.layouts.filter((l) => l.id !== layoutId);
  const activeLayoutId = file.activeLayoutId === layoutId ? (layouts[index] ?? layouts[index - 1]!).id : file.activeLayoutId;
  return { ...file, layouts, activeLayoutId };
}

/** The same arrangement in a new object (the dock library always gives one) is no change. */
export function setDock(file: WorkspaceFile, dock: unknown): WorkspaceFile {
  return mapActiveLayout(file, (state) => (state.dock === dock || JSON.stringify(state.dock) === JSON.stringify(dock) ? state : { ...state, dock }));
}

// ---- panel actions -------------------------------------------------------------------------

/** A reference panel on BTC, D, with the template indicators. At most three. */
export function addReferencePanel(file: WorkspaceFile, newId: NewId): WorkspaceFile {
  return mapActiveLayout(file, (state) => {
    if (state.panels.filter((p) => p.kind === 'reference').length >= FILE_LIMITS.referencePanels) return state;
    const ref = referencePanel(newId);
    return { ...state, panels: [...state.panels, ref.panel], reference: [...state.reference, ref.record] };
  });
}

/** Refuses the coin tabs and the lists; a reference panel goes with its record. */
export function closePanel(file: WorkspaceFile, panelId: string): WorkspaceFile {
  return mapActiveLayout(file, (state) => {
    const panel = state.panels.find((p) => p.id === panelId);
    if (!panel || panel.kind === 'coinTabs' || panel.kind === 'lists') return state;
    return { ...state, panels: state.panels.filter((p) => p !== panel), reference: state.reference.filter((r) => r.panelId !== panelId) };
  });
}

/** Panels that can be closed and brought back, at most one of each. */
export type RestorableKind = 'marketOverview' | 'news' | 'alerts' | 'journal';

export function restorePanel(file: WorkspaceFile, kind: RestorableKind): WorkspaceFile {
  return mapActiveLayout(file, (state) => {
    if (state.panels.some((p) => p.kind === kind)) return state;
    return { ...state, panels: [...state.panels, { id: PANEL_IDS[kind], kind, linkGroup: null }] };
  });
}

export function setReferenceSymbol(file: WorkspaceFile, panelId: string, symbolId: string): WorkspaceFile {
  return mapActiveLayout(file, (state) => {
    const record = state.reference.find((r) => r.panelId === panelId);
    if (!record || record.symbolId === symbolId) return state;
    return { ...state, reference: state.reference.map((r) => (r === record ? { ...r, symbolId } : r)) };
  });
}

/** Changes the pane of a reference panel of the active layout. Same file when `fn` changes nothing. */
export function mapReferencePane(file: WorkspaceFile, paneId: string, fn: (pane: Pane) => Pane): WorkspaceFile {
  return mapActiveLayout(file, (state) => {
    const record = state.reference.find((r) => r.pane.id === paneId);
    if (!record) return state;
    const pane = fn(record.pane);
    if (pane === record.pane) return state;
    return { ...state, reference: state.reference.map((r) => (r === record ? { ...r, pane } : r)) };
  });
}

/** Panes for new tabs: a copy with new ids. Null goes back to the built-in template. */
export function setTemplate(file: WorkspaceFile, panes: Pane[] | null, newId: NewId): WorkspaceFile {
  if (panes === null && file.settings.template === null) return file;
  return { ...file, settings: { ...file.settings, template: panes === null ? null : clonePanes(panes, newId) } };
}

/** The checklist's rows; null removes them, back to the default rows. */
export function setChecklist(file: WorkspaceFile, rows: ChecklistRow[] | null): WorkspaceFile {
  if (rows === null) {
    if (!('checklist' in file.settings)) return file;
    const { checklist: _removed, ...settings } = file.settings;
    return { ...file, settings };
  }
  const checklist = rows.slice(0, CHECKLIST_MAX_ROWS).map((r) => ({ id: r.id, defId: r.defId, params: { ...r.params } }));
  return { ...file, settings: { ...file.settings, checklist } };
}

// ---- validation ----------------------------------------------------------------------------

class Invalid extends Error {}
const fail = (path: string, problem: string): never => {
  throw new Invalid(`${path}: ${problem}`);
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const MARKET_FILTERS: MarketFilter[] = ['crypto', 'tradfi', 'all'];
const PANEL_KINDS: PanelKind[] = ['coinTabs', 'reference', 'lists', 'marketOverview', 'news', 'alerts', 'journal'];

function record(value: unknown, path: string): Record<string, unknown> {
  return isRecord(value) ? value : fail(path, 'not an object');
}
function list(value: unknown, path: string, max: number, min = 0, what = 'entries'): unknown[] {
  if (!Array.isArray(value)) return fail(path, 'not a list');
  if (value.length < min) fail(path, `no ${what}`);
  if (value.length > max) fail(path, `more than ${max}`);
  return value;
}
function text(value: unknown, path: string, max = ID_LENGTH): string {
  if (typeof value !== 'string' || value.length === 0) return fail(path, 'not a non-empty string');
  if (value.length > max) fail(path, `longer than ${max} characters`);
  return value;
}
function name(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > FILE_LIMITS.nameLength) return fail(path, `needs 1 to ${FILE_LIMITS.nameLength} characters`);
  return value;
}
function unique(id: string, seen: Set<string>, path: string): string {
  if (seen.has(id)) fail(path, 'repeated');
  seen.add(id);
  return id;
}

function params(value: unknown, path: string): Params {
  const raw = record(value, path);
  const out: Params = {};
  for (const [key, v] of Object.entries(raw)) {
    if (typeof v === 'number' ? !Number.isFinite(v) : typeof v !== 'string' && typeof v !== 'boolean') fail(`${path}.${key}`, 'not a number, text or true / false');
    out[key] = v as Params[string];
  }
  return out;
}

function pane(value: unknown, path: string, seen: Set<string>): Pane {
  const raw = record(value, path);
  const id = unique(text(raw.id, `${path}.id`), seen, `${path}.id`);
  const tf = raw.tf;
  if (typeof tf !== 'string' || !isTimeframeId(tf)) return fail(`${path}.tf`, 'not a timeframe');
  const indicators = list(raw.indicators, `${path}.indicators`, LIMITS.indicators).map((v, i): IndicatorInstance => {
    const p = `${path}.indicators[${i}]`;
    const ind = record(v, p);
    const instanceId = unique(text(ind.id, `${p}.id`), seen, `${p}.id`);
    // An unknown defId is kept: it may come from a newer version or a script that is not loaded.
    const defId = text(ind.defId, `${p}.defId`);
    if (typeof ind.visible !== 'boolean') fail(`${p}.visible`, 'not true / false');
    return { id: instanceId, defId, params: params(ind.params, `${p}.params`), visible: ind.visible as boolean };
  });
  return { id, tf, indicators };
}

function panes(value: unknown, path: string, seen: Set<string>, min: number): Pane[] {
  return list(value, path, LIMITS.panes, min, 'panes').map((v, i) => pane(v, `${path}[${i}]`, seen));
}

function layoutState(value: unknown, path: string): LayoutState {
  const raw = record(value, path);
  const seen = new Set<string>();
  if (raw.dock !== undefined && raw.dock !== null && !isRecord(raw.dock)) fail(`${path}.dock`, 'neither null nor an object');
  const dock = raw.dock ?? null;

  const panels = list(raw.panels, `${path}.panels`, 64).map((v, i): PanelRecord => {
    const p = `${path}.panels[${i}]`;
    const panel = record(v, p);
    const id = unique(text(panel.id, `${p}.id`), seen, `${p}.id`);
    if (!PANEL_KINDS.includes(panel.kind as PanelKind)) fail(`${p}.kind`, 'not a panel kind');
    if (panel.linkGroup !== null && typeof panel.linkGroup !== 'string') fail(`${p}.linkGroup`, 'neither null nor text');
    const linkGroup = panel.linkGroup === null ? null : text(panel.linkGroup, `${p}.linkGroup`);
    return { id, kind: panel.kind as PanelKind, linkGroup };
  });
  const count = (kind: PanelKind) => panels.filter((p) => p.kind === kind).length;
  if (count('coinTabs') !== 1) fail(`${path}.panels`, 'needs exactly one coinTabs panel');
  if (count('lists') !== 1) fail(`${path}.panels`, 'needs exactly one lists panel');
  if (count('marketOverview') > 1) fail(`${path}.panels`, 'more than one marketOverview panel');
  if (count('news') > 1) fail(`${path}.panels`, 'more than one news panel');
  if (count('alerts') > 1) fail(`${path}.panels`, 'more than one alerts panel');
  if (count('journal') > 1) fail(`${path}.panels`, 'more than one journal panel');
  if (count('reference') > FILE_LIMITS.referencePanels) fail(`${path}.panels`, `more than ${FILE_LIMITS.referencePanels} reference panels`);

  const tabs = list(raw.tabs, `${path}.tabs`, LIMITS.tabs, 1, 'tabs').map((v, i): Tab => {
    const p = `${path}.tabs[${i}]`;
    const tab = record(v, p);
    const id = unique(text(tab.id, `${p}.id`), seen, `${p}.id`);
    return { id, symbolId: text(tab.symbolId, `${p}.symbolId`), panes: panes(tab.panes, `${p}.panes`, seen, 1) };
  });
  const activeTabId = raw.activeTabId;
  if (typeof activeTabId !== 'string' || !tabs.some((t) => t.id === activeTabId)) fail(`${path}.activeTabId`, 'not a tab of this layout');

  const referenceIds = new Set(panels.filter((p) => p.kind === 'reference').map((p) => p.id));
  const used = new Set<string>();
  const reference = list(raw.reference, `${path}.reference`, FILE_LIMITS.referencePanels).map((v, i): ReferenceRecord => {
    const p = `${path}.reference[${i}]`;
    const ref = record(v, p);
    const panelId = text(ref.panelId, `${p}.panelId`);
    if (!referenceIds.has(panelId)) fail(`${p}.panelId`, 'not a reference panel of this layout');
    unique(panelId, used, `${p}.panelId`);
    return { panelId, symbolId: text(ref.symbolId, `${p}.symbolId`), pane: pane(ref.pane, `${p}.pane`, seen) };
  });
  for (const id of referenceIds) if (!used.has(id)) fail(`${path}.reference`, `no record for panel ${id}`);

  return { dock, panels, tabs, activeTabId: activeTabId as string, reference };
}

function symbolList(value: unknown, path: string): SymbolList {
  const raw = record(value, path);
  const id = text(raw.id, `${path}.id`);
  if (id === FUTURES_LIST_ID) fail(`${path}.id`, `${FUTURES_LIST_ID} is reserved for the futures watchlist`);
  const symbols = list(raw.symbols, `${path}.symbols`, FILE_LIMITS.listSymbols).map((s, i) => text(s, `${path}.symbols[${i}]`));
  return { id, name: name(raw.name, `${path}.name`), symbols };
}

/**
 * Lenient, unlike the rest of the file: the checklist is a convenience, so a bad one never rejects
 * the file. Not a list → absent; bad or repeated rows are dropped; params keep primitive values
 * only and are cleaned when the row is evaluated; unknown row ids are kept.
 */
function checklist(value: unknown): ChecklistRow[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const rows: ChecklistRow[] = [];
  for (const v of value) {
    if (rows.length >= CHECKLIST_MAX_ROWS) break;
    if (!isRecord(v) || !isRecord(v.params)) continue;
    const { id, defId } = v;
    if (typeof id !== 'string' || id.length === 0 || id.length > ID_LENGTH || seen.has(id)) continue;
    if (typeof defId !== 'string' || defId.length === 0 || defId.length > ID_LENGTH) continue;
    seen.add(id);
    const params: Params = {};
    for (const [key, p] of Object.entries(v.params)) {
      if (typeof p === 'number' ? Number.isFinite(p) : typeof p === 'string' || typeof p === 'boolean') params[key] = p as Params[string];
    }
    rows.push({ id, defId, params });
  }
  return rows;
}

function settings(value: unknown): Settings {
  const raw = record(value, 'settings');
  if (!MARKET_FILTERS.includes(raw.marketFilter as MarketFilter)) fail('settings.marketFilter', 'not crypto, tradfi or all');
  const template = raw.template === null || raw.template === undefined ? null : panes(raw.template, 'settings.template', new Set(), 0);
  const rows = checklist(raw.checklist);
  return {
    marketFilter: raw.marketFilter as MarketFilter,
    template: template && template.length > 0 ? template : null,
    ...(rows ? { checklist: rows } : {}),
    ...(raw.alertsPanelAdded === true ? { alertsPanelAdded: true } : {}),
    ...(raw.journalPanelAdded === true ? { journalPanelAdded: true } : {}),
  };
}

/**
 * Checks a file from a PUT or an import field by field. The first problem found is returned with
 * its path; otherwise a copy that holds only the known fields. Unknown symbols and indicator ids pass.
 */
export function validateWorkspaceFile(raw: unknown): { ok: true; file: WorkspaceFile } | { ok: false; error: string } {
  try {
    const top = record(raw, 'file');
    if (new TextEncoder().encode(JSON.stringify(top)).length > WORKSPACE_MAX_BYTES) fail('file', `larger than ${WORKSPACE_MAX_BYTES.toLocaleString('en-US')} bytes`);
    if (top.version !== 2) fail('version', 'not 2');
    if (typeof top.rev !== 'number' || !Number.isInteger(top.rev) || top.rev < 0) fail('rev', 'not a whole number of 0 or more');
    const layoutIds = new Set<string>();
    const layouts = list(top.layouts, 'layouts', FILE_LIMITS.layouts, 1, 'layouts').map((v, i): Layout => {
      const p = `layouts[${i}]`;
      const layout = record(v, p);
      const id = unique(text(layout.id, `${p}.id`), layoutIds, `${p}.id`);
      return { id, name: name(layout.name, `${p}.name`), state: layoutState(layout.state, `${p}.state`) };
    });
    if (typeof top.activeLayoutId !== 'string' || !layoutIds.has(top.activeLayoutId)) fail('activeLayoutId', 'not a layout of this file');
    const listIds = new Set<string>();
    const lists = list(top.lists, 'lists', FILE_LIMITS.lists).map((v, i) => {
      const l = symbolList(v, `lists[${i}]`);
      unique(l.id, listIds, `lists[${i}].id`);
      return l;
    });
    if (!listIds.has(SIGNALS_LIST_ID)) fail('lists', `no list with id ${SIGNALS_LIST_ID}`);
    if (typeof top.activeListId !== 'string' || (top.activeListId !== FUTURES_LIST_ID && !listIds.has(top.activeListId))) fail('activeListId', 'neither futures nor a list of this file');
    return {
      ok: true,
      file: fillNewPanels(
        fillDivergenceDefaults({ version: 2, rev: top.rev as number, layouts, activeLayoutId: top.activeLayoutId as string, lists, activeListId: top.activeListId as string, settings: settings(top.settings) }),
      ),
    };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: error.message };
    throw error;
  }
}
