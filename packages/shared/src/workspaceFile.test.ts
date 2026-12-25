import { describe, expect, it } from 'vitest';
import { FUTURES_LIST_ID, SIGNALS_LIST_ID } from './lists';
import { defaultWorkspace, newTab, paneOps, setMarketFilter, setPaneTf, type Workspace } from './workspace';
import {
  FILE_LIMITS,
  PANEL_IDS,
  activateLayout,
  activeLayout,
  addReferencePanel,
  closePanel,
  defaultWorkspaceFile,
  deleteLayout,
  CHECKLIST_MAX_ROWS,
  fillAlertsPanel,
  fillJournalPanel,
  fillDivergenceDefaults,
  fromV1,
  mapReferencePane,
  renameLayout,
  restorePanel,
  saveLayoutAs,
  setDock,
  setReferenceSymbol,
  setChecklist,
  setTemplate,
  validateWorkspaceFile,
  WORKSPACE_MAX_BYTES,
  withWorkspace,
  workspaceOf,
  type WorkspaceFile,
} from './workspaceFile';

function ids() {
  let n = 0;
  return () => `id${++n}`;
}
const fresh = () => {
  const newId = ids();
  return { file: defaultWorkspaceFile(newId), newId };
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const isFile = (value: WorkspaceFile | { error: string }): value is WorkspaceFile => !('error' in value);
const must = (value: WorkspaceFile | { error: string }): WorkspaceFile => {
  if (!isFile(value)) throw new Error(value.error);
  return value;
};
const errorOf = (raw: unknown): string => {
  const result = validateWorkspaceFile(raw);
  if (result.ok) throw new Error('expected a rejection');
  return result.error;
};

describe('default file', () => {
  it('has one Default layout with the coin tabs, lists, placeholders and a BTC D reference panel', () => {
    const { file } = fresh();
    expect(file.version).toBe(2);
    expect(file.rev).toBe(0);
    expect(file.layouts).toHaveLength(1);
    const layout = file.layouts[0]!;
    expect(layout.name).toBe('Default');
    expect(file.activeLayoutId).toBe(layout.id);
    expect(layout.state.dock).toBeNull();
    const kinds = layout.state.panels.map((p) => [p.kind, p.linkGroup]);
    expect(kinds).toEqual(expect.arrayContaining([['coinTabs', 'main'], ['lists', 'main'], ['marketOverview', null], ['news', null], ['reference', null], ['alerts', null], ['journal', null]]));
    expect(kinds).toHaveLength(7);
    expect(layout.state.panels.map((p) => p.id)).toEqual(expect.arrayContaining([PANEL_IDS.coinTabs, PANEL_IDS.lists, PANEL_IDS.marketOverview, PANEL_IDS.news]));
    const refPanel = layout.state.panels.find((p) => p.kind === 'reference')!;
    expect(refPanel.id).toMatch(/^ref-/);
    expect(layout.state.reference).toHaveLength(1);
    expect(layout.state.reference[0]).toMatchObject({ panelId: refPanel.id, symbolId: 'BTCUSDT_PERP' });
    expect(layout.state.reference[0]!.pane.tf).toBe('1d');
    expect(layout.state.reference[0]!.pane.indicators.map((i) => i.defId)).toEqual(['bb', 'volume', 'oi', 'rsi', 'stochrsi']);
    expect(layout.state.tabs).toHaveLength(1);
    expect(layout.state.tabs[0]!.symbolId).toBe('BTCUSDT_PERP');
    expect(file.lists).toEqual([{ id: SIGNALS_LIST_ID, name: 'Signals', symbols: [] }]);
    expect(file.activeListId).toBe(FUTURES_LIST_ID);
    expect(file.settings).toEqual({ marketFilter: 'crypto', template: null, alertsPanelAdded: true, journalPanelAdded: true });
  });

  it('validates', () => {
    const { file } = fresh();
    expect(validateWorkspaceFile(clone(file))).toEqual({ ok: true, file });
  });
});

describe('workspaceOf / withWorkspace', () => {
  it('round-trips the active layout and the global settings', () => {
    const { file, newId } = fresh();
    const ws = workspaceOf(file);
    expect(ws.version).toBe(1);
    expect(ws.tabs).toBe(activeLayout(file).state.tabs);
    expect(ws.activeTabId).toBe(activeLayout(file).state.activeTabId);
    expect(ws.settings).toBe(file.settings);
    const next = withWorkspace(file, (w) => setMarketFilter(newTab(w, newId), 'all'));
    expect(activeLayout(next).state.tabs).toHaveLength(2);
    expect(activeLayout(next).state.activeTabId).toBe(activeLayout(next).state.tabs[1]!.id);
    expect(next.settings.marketFilter).toBe('all');
    expect(workspaceOf(next).tabs).toHaveLength(2);
  });

  it('returns the same file when nothing changed, and setDock leaves the tabs array alone', () => {
    const { file } = fresh();
    expect(withWorkspace(file, (w) => w)).toBe(file);
    expect(withWorkspace(file, (w) => setMarketFilter(w, 'crypto'))).toBe(file);
    const docked = setDock(file, { grid: {} });
    expect(activeLayout(docked).state.dock).toEqual({ grid: {} });
    expect(workspaceOf(docked).tabs).toBe(workspaceOf(file).tabs);
    expect(docked.settings).toBe(file.settings);
  });

  it('setDock with an equal arrangement in a new object is no change', () => {
    const { file } = fresh();
    const docked = setDock(file, { grid: { root: [1, 2] }, activeGroup: 'g1' });
    expect(setDock(docked, { grid: { root: [1, 2] }, activeGroup: 'g1' })).toBe(docked);
    expect(setDock(docked, { grid: { root: [1, 3] }, activeGroup: 'g1' })).not.toBe(docked);
  });

  it('changes only the active layout', () => {
    const { file, newId } = fresh();
    const two = must(saveLayoutAs(file, 'Second', newId));
    const changed = withWorkspace(two, (w) => newTab(w, newId));
    expect(changed.layouts[0]!.state.tabs).toHaveLength(1);
    expect(changed.layouts[1]!.state.tabs).toHaveLength(2);
  });
});

describe('fromV1', () => {
  it('keeps the tabs, panes, indicator ids, market filter and template', () => {
    const newId = ids();
    let ws: Workspace = defaultWorkspace(newId);
    ws = newTab(ws, newId);
    ws = setMarketFilter(ws, 'tradfi');
    ws = { ...ws, settings: { ...ws.settings, template: [ws.tabs[0]!.panes[0]!] } };
    const file = fromV1(ws, newId);
    const layout = activeLayout(file);
    expect(layout.state.tabs).toEqual(ws.tabs);
    expect(layout.state.activeTabId).toBe(ws.activeTabId);
    expect(file.settings).toEqual({ ...ws.settings, alertsPanelAdded: true, journalPanelAdded: true });
    expect(layout.state.panels.some((p) => p.kind === 'reference')).toBe(true);
    expect(validateWorkspaceFile(clone(file)).ok).toBe(true);
  });
});

describe('validateWorkspaceFile', () => {
  const base = () => clone(fresh().file) as any;
  const layout0 = (raw: any) => raw.layouts[0].state;

  it('rejects anything that is not a version 2 file', () => {
    expect(errorOf(null)).toMatch(/file/);
    expect(errorOf({ ...base(), version: 1 })).toMatch(/^version/);
  });
  it('rejects a file larger than WORKSPACE_MAX_BYTES, which the count limits alone allow', () => {
    const raw = base();
    raw.lists = [raw.lists[0], ...Array.from({ length: 99 }, (_, i) => ({ id: `l${i}`, name: `L${i}`, symbols: Array.from({ length: 2000 }, (_, j) => `S${j}USDT_PERP`) }))];
    expect(errorOf(raw)).toMatch(/^file: larger than/);
  });
  it('accepts a file of exactly WORKSPACE_MAX_BYTES (UTF-8, compact JSON)', () => {
    const raw = base();
    const size = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
    layout0(raw).dock = { pad: '' };
    layout0(raw).dock.pad = 'é'.repeat(Math.floor((WORKSPACE_MAX_BYTES - size(raw)) / 2));
    if (size(raw) < WORKSPACE_MAX_BYTES) layout0(raw).dock.pad += 'x';
    expect(size(raw)).toBe(WORKSPACE_MAX_BYTES);
    expect(validateWorkspaceFile(raw).ok).toBe(true);
    layout0(raw).dock.pad += 'x';
    expect(errorOf(raw)).toMatch(/^file: larger than/);
  });
  it('rejects a rev that is not a non-negative integer', () => {
    expect(errorOf({ ...base(), rev: -1 })).toMatch(/^rev/);
    expect(errorOf({ ...base(), rev: 1.5 })).toMatch(/^rev/);
    expect(errorOf({ ...base(), rev: '3' })).toMatch(/^rev/);
  });
  it('rejects no layouts and more than 40', () => {
    expect(errorOf({ ...base(), layouts: [] })).toMatch(/^layouts/);
    const raw = base();
    raw.layouts = Array.from({ length: 41 }, (_, i) => ({ ...raw.layouts[0], id: `L${i}`, name: `L${i}` }));
    raw.activeLayoutId = 'L0';
    expect(errorOf(raw)).toMatch(/^layouts: more than 40/);
  });
  it('rejects a layout without exactly one coinTabs and one lists panel', () => {
    const raw = base();
    layout0(raw).panels = layout0(raw).panels.filter((p: any) => p.kind !== 'coinTabs');
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.panels: .*coinTabs/);
    const raw2 = base();
    layout0(raw2).panels.push({ id: 'lists2', kind: 'lists', linkGroup: 'main' });
    expect(errorOf(raw2)).toMatch(/^layouts\[0\]\.state\.panels: .*lists/);
  });
  it('rejects a second marketOverview or news panel', () => {
    const raw = base();
    layout0(raw).panels.push({ id: 'news2', kind: 'news', linkGroup: null });
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.panels: .*news/);
    const raw2 = base();
    layout0(raw2).panels.push({ id: 'mo2', kind: 'marketOverview', linkGroup: null });
    expect(errorOf(raw2)).toMatch(/^layouts\[0\]\.state\.panels: .*marketOverview/);
  });
  it('rejects an unknown panel kind', () => {
    const raw = base();
    layout0(raw).panels.push({ id: 'x', kind: 'chat', linkGroup: null });
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.panels\[7\]\.kind/);
  });
  it('rejects more than 3 reference panels', () => {
    const raw = base();
    const st = layout0(raw);
    for (let i = 0; i < 3; i++) {
      const id = `ref-x${i}`;
      st.panels.push({ id, kind: 'reference', linkGroup: null });
      st.reference.push({ panelId: id, symbolId: 'BTCUSDT_PERP', pane: { id: `p${i}`, tf: '1d', indicators: [] } });
    }
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.panels: more than 3 reference/);
  });
  it('rejects reference records that do not match the reference panels one to one', () => {
    const raw = base();
    layout0(raw).reference = [];
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.reference/);
    const raw2 = base();
    layout0(raw2).reference[0].panelId = 'ref-nothing';
    expect(errorOf(raw2)).toMatch(/^layouts\[0\]\.state\.reference\[0\]\.panelId/);
    const raw3 = base();
    layout0(raw3).reference.push({ ...layout0(raw3).reference[0], pane: { id: 'other', tf: '1d', indicators: [] } });
    expect(errorOf(raw3)).toMatch(/^layouts\[0\]\.state\.reference\[1\]\.panelId/);
  });
  it('rejects no tabs, more than 40 tabs and a tab without panes', () => {
    const raw = base();
    layout0(raw).tabs = [];
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.tabs: /);
    const raw2 = base();
    layout0(raw2).tabs = Array.from({ length: 41 }, (_, i) => ({ id: `t${i}`, symbolId: 'BTCUSDT_PERP', panes: [{ id: `p${i}`, tf: '1m', indicators: [] }] }));
    layout0(raw2).activeTabId = 't0';
    expect(errorOf(raw2)).toMatch(/^layouts\[0\]\.state\.tabs: more than 40/);
    const raw3 = base();
    layout0(raw3).tabs[0].panes = [];
    expect(errorOf(raw3)).toMatch(/^layouts\[0\]\.state\.tabs\[0\]\.panes: /);
  });
  it('rejects more than 16 panes and more than 20 indicators', () => {
    const raw = base();
    layout0(raw).tabs[0].panes = Array.from({ length: 17 }, (_, i) => ({ id: `p${i}`, tf: '1m', indicators: [] }));
    expect(errorOf(raw)).toBe('layouts[0].state.tabs[0].panes: more than 16');
    const raw2 = base();
    layout0(raw2).tabs[0].panes[0].indicators = Array.from({ length: 21 }, (_, i) => ({ id: `i${i}`, defId: 'ema', params: {}, visible: true }));
    expect(errorOf(raw2)).toBe('layouts[0].state.tabs[0].panes[0].indicators: more than 20');
  });
  it('rejects a tf that is not a timeframe', () => {
    const raw = base();
    layout0(raw).tabs[0].panes[1].tf = '2m';
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.tabs\[0\]\.panes\[1\]\.tf/);
    const raw2 = base();
    layout0(raw2).reference[0].pane.tf = '1M';
    expect(errorOf(raw2)).toMatch(/^layouts\[0\]\.state\.reference\[0\]\.pane\.tf/);
  });
  it('rejects a repeated id inside a layout', () => {
    const raw = base();
    const panes = layout0(raw).tabs[0].panes;
    panes[1].id = panes[0].id;
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.tabs\[0\]\.panes\[1\]\.id: repeated/);
    const raw2 = base();
    layout0(raw2).reference[0].pane.indicators[0].id = layout0(raw2).tabs[0].panes[0].indicators[0].id;
    expect(errorOf(raw2)).toMatch(/^layouts\[0\]\.state\.reference\[0\]\.pane\.indicators\[0\]\.id: repeated/);
  });
  it('accepts the same ids in two different layouts, but not two layouts with one id', () => {
    const { file, newId } = fresh();
    const two = clone(must(saveLayoutAs(file, 'Copy', newId))) as any;
    expect(validateWorkspaceFile(two).ok).toBe(true);
    two.layouts[1].id = two.layouts[0].id;
    expect(errorOf(two)).toMatch(/^layouts\[1\]\.id: repeated/);
  });
  it('rejects active ids that point nowhere', () => {
    expect(errorOf({ ...base(), activeLayoutId: 'nope' })).toMatch(/^activeLayoutId/);
    const raw = base();
    layout0(raw).activeTabId = 'nope';
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.activeTabId/);
    expect(errorOf({ ...base(), activeListId: 'nope' })).toMatch(/^activeListId/);
    expect(validateWorkspaceFile({ ...base(), activeListId: SIGNALS_LIST_ID }).ok).toBe(true);
  });
  it('rejects a file without the Signals list', () => {
    expect(errorOf({ ...base(), lists: [] })).toMatch(/^lists: .*signals/);
  });
  it('rejects more than 100 lists and more than 2,000 symbols in one', () => {
    const raw = base();
    raw.lists = [raw.lists[0], ...Array.from({ length: 100 }, (_, i) => ({ id: `l${i}`, name: `List ${i}`, symbols: [] }))];
    expect(errorOf(raw)).toMatch(/^lists: more than 100/);
    const raw2 = base();
    raw2.lists[0].symbols = Array.from({ length: 2001 }, (_, i) => `S${i}USDT_PERP`);
    expect(errorOf(raw2)).toMatch(/^lists\[0\]\.symbols: more than 2000/);
  });
  it('rejects names that are empty or longer than 40 and ids longer than 64', () => {
    const raw = base();
    raw.layouts[0].name = '';
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.name/);
    const raw2 = base();
    raw2.lists[0].name = 'x'.repeat(41);
    expect(errorOf(raw2)).toMatch(/^lists\[0\]\.name/);
    const raw3 = base();
    layout0(raw3).tabs[0].symbolId = 'X'.repeat(65);
    expect(errorOf(raw3)).toMatch(/^layouts\[0\]\.state\.tabs\[0\]\.symbolId/);
    const raw4 = base();
    layout0(raw4).tabs[0].panes[0].indicators[0].defId = 'd'.repeat(65);
    expect(errorOf(raw4)).toMatch(/^layouts\[0\]\.state\.tabs\[0\]\.panes\[0\]\.indicators\[0\]\.defId/);
    const raw5 = base();
    raw5.lists[0].symbols = ['S'.repeat(65)];
    expect(errorOf(raw5)).toMatch(/^lists\[0\]\.symbols\[0\]/);
    const raw6 = base();
    raw6.layouts[0].id = 'i'.repeat(65);
    raw6.activeLayoutId = raw6.layouts[0].id;
    expect(errorOf(raw6)).toMatch(/^layouts\[0\]\.id/);
  });
  it('rejects a dock that is neither null nor an object, and a bad template or market filter', () => {
    const raw = base();
    layout0(raw).dock = 'grid';
    expect(errorOf(raw)).toMatch(/^layouts\[0\]\.state\.dock/);
    const raw2 = base();
    raw2.settings.template = Array.from({ length: 17 }, (_, i) => ({ id: `p${i}`, tf: '1m', indicators: [] }));
    expect(errorOf(raw2)).toMatch(/^settings\.template: more than 16/);
    const raw3 = base();
    raw3.settings.marketFilter = 'stocks';
    expect(errorOf(raw3)).toMatch(/^settings\.marketFilter/);
  });
  it('keeps unknown symbols and unknown indicator ids', () => {
    const raw = base();
    layout0(raw).tabs[0].symbolId = 'NOSUCHUSDT_PERP';
    layout0(raw).tabs[0].panes[0].indicators.push({ id: 'mine', defId: 'my-script', params: { n: 3 }, visible: true });
    raw.lists[0].symbols = ['GONEUSDT_PERP'];
    const result = validateWorkspaceFile(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const st = activeLayout(result.file).state;
    expect(st.tabs[0]!.symbolId).toBe('NOSUCHUSDT_PERP');
    expect(st.tabs[0]!.panes[0]!.indicators.at(-1)).toEqual({ id: 'mine', defId: 'my-script', params: { n: 3 }, visible: true });
    expect(result.file.lists[0]!.symbols).toEqual(['GONEUSDT_PERP']);
  });
  it('drops unknown extra fields and passes the dock through', () => {
    const raw = base();
    raw.extra = 1;
    raw.layouts[0].colour = 'red';
    layout0(raw).tabs[0].pinned = true;
    layout0(raw).tabs[0].panes[0].zoom = 2;
    raw.lists[0].owner = 'me';
    raw.settings.theme = 'dark';
    layout0(raw).dock = { grid: { root: { type: 'branch', data: [] } }, panels: {} };
    const result = validateWorkspaceFile(raw);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file).not.toHaveProperty('extra');
    expect(result.file.layouts[0]).not.toHaveProperty('colour');
    expect(result.file.layouts[0]!.state.tabs[0]).not.toHaveProperty('pinned');
    expect(result.file.layouts[0]!.state.tabs[0]!.panes[0]).not.toHaveProperty('zoom');
    expect(result.file.lists[0]).not.toHaveProperty('owner');
    expect(result.file.settings).toEqual({ marketFilter: 'crypto', template: null, alertsPanelAdded: true, journalPanelAdded: true });
    expect(result.file.layouts[0]!.state.dock).toEqual({ grid: { root: { type: 'branch', data: [] } }, panels: {} });
  });
});

describe('layout actions', () => {
  it('save as copies the active layout, makes the copy active, and the copy is independent afterwards', () => {
    const { file, newId } = fresh();
    const two = must(saveLayoutAs(file, '  Scalping  ', newId));
    expect(two.layouts.map((l) => l.name)).toEqual(['Default', 'Scalping']);
    expect(two.activeLayoutId).toBe(two.layouts[1]!.id);
    expect(two.layouts[1]!.state).toEqual(two.layouts[0]!.state);
    const paneId = two.layouts[1]!.state.tabs[0]!.panes[0]!.id;
    const changed = withWorkspace(two, (w) => setPaneTf(w, paneId, '1w'));
    expect(changed.layouts[1]!.state.tabs[0]!.panes[0]!.tf).toBe('1w');
    expect(changed.layouts[0]!.state.tabs[0]!.panes[0]!.tf).toBe('1m');
  });

  it('refuses empty, too long and repeated names (ignoring case) with a sentence', () => {
    const { file, newId } = fresh();
    for (const name of ['', '   ', 'x'.repeat(41), 'default', ' DEFAULT ']) {
      const result = saveLayoutAs(file, name, newId);
      expect(isFile(result)).toBe(false);
      if (!isFile(result)) expect(result.error).toMatch(/\.$/);
    }
  });

  it('refuses a 41st layout', () => {
    const { file, newId } = fresh();
    let f = file;
    for (let i = 2; i <= FILE_LIMITS.layouts; i++) f = must(saveLayoutAs(f, `L${i}`, newId));
    expect(f.layouts).toHaveLength(40);
    const result = saveLayoutAs(f, 'One more', newId);
    expect(isFile(result)).toBe(false);
    if (!isFile(result)) expect(result.error).toMatch(/40/);
  });

  it('renames with the same rules, and keeps its own name allowed', () => {
    const { file, newId } = fresh();
    const two = must(saveLayoutAs(file, 'Second', newId));
    const id = two.layouts[1]!.id;
    expect(must(renameLayout(two, id, 'Third')).layouts[1]!.name).toBe('Third');
    expect(must(renameLayout(two, id, 'SECOND')).layouts[1]!.name).toBe('SECOND');
    expect(isFile(renameLayout(two, id, 'default'))).toBe(false);
    expect(isFile(renameLayout(two, id, ''))).toBe(false);
  });

  it('switches layouts, and the last layout cannot be deleted', () => {
    const { file, newId } = fresh();
    expect(deleteLayout(file, file.activeLayoutId)).toBe(file);
    const two = must(saveLayoutAs(file, 'Second', newId));
    const back = activateLayout(two, two.layouts[0]!.id);
    expect(back.activeLayoutId).toBe(two.layouts[0]!.id);
    expect(activateLayout(back, back.activeLayoutId)).toBe(back);
    expect(activateLayout(back, 'nope')).toBe(back);
  });

  it('deleting the active layout activates a neighbour', () => {
    const { file, newId } = fresh();
    let f = must(saveLayoutAs(file, 'B', newId));
    f = must(saveLayoutAs(f, 'C', newId));
    const [a, b, c] = f.layouts.map((l) => l.id);
    const middle = deleteLayout(activateLayout(f, b!), b!);
    expect(middle.layouts.map((l) => l.id)).toEqual([a, c]);
    expect(middle.activeLayoutId).toBe(c);
    const last = deleteLayout(f, c!);
    expect(last.activeLayoutId).toBe(b);
    const other = deleteLayout(f, a!);
    expect(other.activeLayoutId).toBe(c);
  });
});

describe('panel actions', () => {
  it('adds reference panels with BTC on D, up to three', () => {
    const { file, newId } = fresh();
    const two = addReferencePanel(file, newId);
    const st = activeLayout(two).state;
    expect(st.panels.filter((p) => p.kind === 'reference')).toHaveLength(2);
    expect(st.reference).toHaveLength(2);
    expect(st.reference[1]).toMatchObject({ symbolId: 'BTCUSDT_PERP' });
    expect(st.reference[1]!.pane.tf).toBe('1d');
    expect(st.panels.find((p) => p.id === st.reference[1]!.panelId)).toMatchObject({ kind: 'reference', linkGroup: null });
    const three = addReferencePanel(two, newId);
    expect(addReferencePanel(three, newId)).toBe(three);
    expect(validateWorkspaceFile(clone(three)).ok).toBe(true);
  });

  it('refuses to close the coin tabs and the lists', () => {
    const { file } = fresh();
    expect(closePanel(file, PANEL_IDS.coinTabs)).toBe(file);
    expect(closePanel(file, PANEL_IDS.lists)).toBe(file);
    expect(closePanel(file, 'nope')).toBe(file);
  });

  it('closes a reference panel with its record', () => {
    const { file } = fresh();
    const ref = activeLayout(file).state.reference[0]!;
    const closed = closePanel(file, ref.panelId);
    expect(activeLayout(closed).state.panels.some((p) => p.id === ref.panelId)).toBe(false);
    expect(activeLayout(closed).state.reference).toEqual([]);
    expect(validateWorkspaceFile(clone(closed)).ok).toBe(true);
  });

  it('closes and restores News', () => {
    const { file } = fresh();
    const closed = closePanel(file, PANEL_IDS.news);
    expect(activeLayout(closed).state.panels.some((p) => p.kind === 'news')).toBe(false);
    const restored = restorePanel(closed, 'news');
    expect(activeLayout(restored).state.panels.filter((p) => p.kind === 'news')).toEqual([{ id: PANEL_IDS.news, kind: 'news', linkGroup: null }]);
    expect(restorePanel(restored, 'news')).toBe(restored);
  });

  it('changes a reference symbol and a reference pane through paneOps', () => {
    const { file } = fresh();
    const ref = activeLayout(file).state.reference[0]!;
    const eth = setReferenceSymbol(file, ref.panelId, 'ETHUSDT_PERP');
    expect(activeLayout(eth).state.reference[0]!.symbolId).toBe('ETHUSDT_PERP');
    expect(setReferenceSymbol(eth, ref.panelId, 'ETHUSDT_PERP')).toBe(eth);
    const h4 = mapReferencePane(file, ref.pane.id, (p) => paneOps.setTf(p, '4h'));
    expect(activeLayout(h4).state.reference[0]!.pane.tf).toBe('4h');
    expect(workspaceOf(h4).tabs).toBe(workspaceOf(file).tabs);
    expect(mapReferencePane(file, ref.pane.id, (p) => paneOps.setTf(p, '1d'))).toBe(file);
    expect(mapReferencePane(file, 'nope', (p) => paneOps.setTf(p, '4h'))).toBe(file);
  });
});

describe('the Alerts panel', () => {
  /** A file as saved before milestone 4: no alerts panel, no flag. */
  const older = (file: WorkspaceFile): WorkspaceFile => {
    const { alertsPanelAdded: _flag, ...settings } = file.settings;
    return { ...file, settings, layouts: file.layouts.map((l) => ({ ...l, state: { ...l.state, panels: l.state.panels.filter((p) => p.kind !== 'alerts') } })) };
  };

  it('a saved file without it gains it once in every layout', () => {
    const { file, newId } = fresh();
    const two = saveLayoutAs(file, 'Second', newId);
    if ('error' in two) throw new Error(two.error);
    const result = validateWorkspaceFile(clone(older(two)));
    if (!result.ok) throw new Error(result.error);
    for (const layout of result.file.layouts) expect(layout.state.panels.filter((p) => p.kind === 'alerts')).toEqual([{ id: PANEL_IDS.alerts, kind: 'alerts', linkGroup: null }]);
    expect(result.file.settings.alertsPanelAdded).toBe(true);
  });

  it('once closed it is not added again; restorePanel brings it back', () => {
    const { file } = fresh();
    const closed = closePanel(file, PANEL_IDS.alerts);
    expect(activeLayout(closed).state.panels.some((p) => p.kind === 'alerts')).toBe(false);
    const again = validateWorkspaceFile(clone(closed));
    if (!again.ok) throw new Error(again.error);
    expect(activeLayout(again.file).state.panels.some((p) => p.kind === 'alerts')).toBe(false);
    expect(fillAlertsPanel(again.file)).toBe(again.file);
    const restored = restorePanel(closed, 'alerts');
    expect(activeLayout(restored).state.panels.filter((p) => p.kind === 'alerts')).toHaveLength(1);
  });

  it('a file with two alerts panels in a layout is refused', () => {
    const { file } = fresh();
    const raw = clone(file);
    (raw as any).layouts[0].state.panels.push({ id: 'alerts2', kind: 'alerts', linkGroup: null });
    expect(validateWorkspaceFile(raw)).toMatchObject({ ok: false, error: expect.stringContaining('more than one alerts panel') });
  });
});

describe('the Journal panel', () => {
  it('a file saved before milestone 6 gains it once in every layout; closed, it stays closed', () => {
    const { file } = fresh();
    const { journalPanelAdded: _flag, ...settings } = file.settings;
    const older = { ...file, settings, layouts: file.layouts.map((l) => ({ ...l, state: { ...l.state, panels: l.state.panels.filter((p) => p.kind !== 'journal') } })) };
    const result = validateWorkspaceFile(clone(older));
    if (!result.ok) throw new Error(result.error);
    expect(activeLayout(result.file).state.panels.filter((p) => p.kind === 'journal')).toEqual([{ id: PANEL_IDS.journal, kind: 'journal', linkGroup: null }]);
    const closed = validateWorkspaceFile(clone(closePanel(result.file, PANEL_IDS.journal)));
    if (!closed.ok) throw new Error(closed.error);
    expect(activeLayout(closed.file).state.panels.some((p) => p.kind === 'journal')).toBe(false);
    expect(fillJournalPanel(closed.file)).toBe(closed.file);
    expect(activeLayout(restorePanel(closed.file, 'journal')).state.panels.some((p) => p.kind === 'journal')).toBe(true);
  });

  it('a file with two is refused', () => {
    const { file } = fresh();
    const raw = clone(file);
    (raw as any).layouts[0].state.panels.push({ id: 'journal2', kind: 'journal', linkGroup: null });
    expect(validateWorkspaceFile(raw)).toMatchObject({ ok: false, error: expect.stringContaining('more than one journal panel') });
  });
});

describe('setTemplate', () => {
  it('stores a copy with new ids, and null clears it', () => {
    const { file, newId } = fresh();
    const panes = activeLayout(file).state.tabs[0]!.panes.slice(0, 2);
    const set = setTemplate(file, panes, newId);
    const template = set.settings.template!;
    expect(template.map((p) => p.tf)).toEqual(['1m', '5m']);
    expect(template[0]!.id).not.toBe(panes[0]!.id);
    expect(template[0]!.indicators[0]!.id).not.toBe(panes[0]!.indicators[0]!.id);
    expect(template[0]!.indicators.map((i) => i.defId)).toEqual(panes[0]!.indicators.map((i) => i.defId));
    expect(setTemplate(set, null, newId).settings.template).toBeNull();
    expect(setTemplate(file, null, newId)).toBe(file);
  });
});

describe('divergence defaults in saved files', () => {
  type P = { tf: string; indicators: { defId: string; params: Record<string, unknown> }[] };
  const stripDiv = (pane: P) => pane.indicators.forEach((i) => delete i.params.div);
  /** A file as saved before this milestone: no div keys anywhere, with a saved template of a 1m and a 4h pane. */
  const oldFile = () => {
    const { file } = fresh();
    const old = clone(file) as any;
    old.settings.template = clone(activeLayout(file).state.tabs[0]!.panes.filter((p) => p.tf === '1m' || p.tf === '4h'));
    for (const layout of old.layouts) {
      for (const tab of layout.state.tabs) tab.panes.forEach(stripDiv);
      for (const ref of layout.state.reference) stripDiv(ref.pane);
    }
    old.settings.template.forEach(stripDiv);
    return old;
  };
  const divs = (pane: P) => pane.indicators.filter((i) => i.defId === 'rsi' || i.defId === 'stochrsi').map((i) => i.params.div);

  it('fills div on a file saved before this milestone', () => {
    const result = validateWorkspaceFile(oldFile());
    if (!result.ok) throw new Error(result.error);
    const state = activeLayout(result.file).state;
    expect(state.tabs[0]!.panes.map(divs)).toEqual([[false, false], [false, false], [true, true], [true, true]]);
    expect(divs(state.reference[0]!.pane)).toEqual([true, true]);
    expect(result.file.settings.template!.map(divs)).toEqual([[false, false], [true, true]]);
  });

  it('never overwrites an existing div value', () => {
    const old = oldFile();
    const panes = old.layouts[0].state.tabs[0].panes;
    panes[0].indicators.find((i: any) => i.defId === 'rsi').params.div = true; // 1m
    panes[2].indicators.find((i: any) => i.defId === 'rsi').params.div = false; // 4h
    const result = validateWorkspaceFile(old);
    if (!result.ok) throw new Error(result.error);
    const filled = activeLayout(result.file).state.tabs[0]!.panes;
    expect(divs(filled[0]!)).toEqual([true, false]);
    expect(divs(filled[2]!)).toEqual([false, true]);
  });

  it('leaves other indicators and unknown ids alone', () => {
    const old = oldFile();
    old.layouts[0].state.tabs[0].panes[2].indicators.push({ id: 'zz', defId: 'from-the-future', params: { x: 1 }, visible: true });
    const result = validateWorkspaceFile(old);
    if (!result.ok) throw new Error(result.error);
    const pane = activeLayout(result.file).state.tabs[0]!.panes[2]!;
    expect(pane.indicators.find((i) => i.id === 'zz')).toEqual({ id: 'zz', defId: 'from-the-future', params: { x: 1 }, visible: true });
    expect(pane.indicators.find((i) => i.defId === 'bb')!.params).not.toHaveProperty('div');
  });

  it('validateWorkspaceFile returns the filled file and is idempotent', () => {
    const first = validateWorkspaceFile(oldFile());
    if (!first.ok) throw new Error(first.error);
    const second = validateWorkspaceFile(clone(first.file));
    if (!second.ok) throw new Error(second.error);
    expect(second.file).toEqual(first.file);
    expect(fillDivergenceDefaults(first.file)).toBe(first.file);
  });

  it('fromV1 fills div on a 2a workspace', () => {
    const newId = ids();
    const ws = clone(defaultWorkspace(newId));
    ws.tabs[0]!.panes.forEach((p) => stripDiv(p as P));
    const file = fromV1(ws, newId);
    expect(activeLayout(file).state.tabs[0]!.panes.map(divs)).toEqual([[false, false], [false, false], [true, true], [true, true]]);
  });
});

describe('settings.checklist', () => {
  const withChecklist = (checklist: unknown) => {
    const raw = clone(fresh().file) as any;
    raw.settings.checklist = checklist;
    return validateWorkspaceFile(raw);
  };
  const ok = (result: ReturnType<typeof validateWorkspaceFile>) => {
    if (!result.ok) throw new Error(result.error);
    return result.file;
  };

  it('a file without settings.checklist validates and has no checklist key', () => {
    expect(ok(validateWorkspaceFile(clone(fresh().file))).settings).not.toHaveProperty('checklist');
    expect(ok(withChecklist(null)).settings).not.toHaveProperty('checklist');
  });

  it('keeps a valid checklist, including a row with an unknown defId', () => {
    const rows = [
      { id: 'a', defId: 'trend', params: { tf: '1h', length: 20 } },
      { id: 'b', defId: 'longShort', params: { side: 'top', on: true } },
    ];
    expect(ok(withChecklist(rows)).settings.checklist).toEqual(rows);
    expect(ok(withChecklist([])).settings.checklist).toEqual([]);
  });

  it('drops a checklist that is not an array, and bad entries, without rejecting the file', () => {
    expect(ok(withChecklist('rows')).settings).not.toHaveProperty('checklist');
    expect(ok(withChecklist({ a: 1 })).settings).not.toHaveProperty('checklist');
    const rows = [
      { id: 'a', defId: 'trend', params: {} },
      { id: 'a', defId: 'funding', params: {} }, // repeated id
      { id: 7, defId: 'trend', params: {} },
      { id: 'c', params: {} },
      { id: 'd', defId: 'trend', params: [1, 2] },
      { id: 'e', defId: 'trend' },
      'row',
      null,
      { id: 'f', defId: 'volume', params: { avgBars: 'lots' } }, // wrong type: kept, cleaned when evaluated
    ];
    expect(ok(withChecklist(rows)).settings.checklist).toEqual([
      { id: 'a', defId: 'trend', params: {} },
      { id: 'f', defId: 'volume', params: { avgBars: 'lots' } },
    ]);
  });

  it('drops non-primitive param values', () => {
    const rows = [{ id: 'a', defId: 'trend', params: { tf: '4h', nested: { x: 1 }, list: [1], nan: null, length: 50, on: false } }];
    expect(ok(withChecklist(rows)).settings.checklist).toEqual([{ id: 'a', defId: 'trend', params: { tf: '4h', length: 50, on: false } }]);
  });

  it('cuts the list to 30 rows', () => {
    const rows = Array.from({ length: 35 }, (_, i) => ({ id: `r${i}`, defId: 'trend', params: {} }));
    expect(CHECKLIST_MAX_ROWS).toBe(30);
    expect(ok(withChecklist(rows)).settings.checklist!.map((r) => r.id)).toEqual(rows.slice(0, 30).map((r) => r.id));
  });

  it('export then import keeps the checklist', () => {
    const rows = [{ id: 'x', defId: 'priceOi', params: { tf: '1h' } }];
    const file = setChecklist(fresh().file, rows);
    expect(ok(validateWorkspaceFile(JSON.parse(JSON.stringify(file)))).settings.checklist).toEqual(rows);
  });

  it('setChecklist(null) goes back to the defaults', () => {
    const { file } = fresh();
    expect(setChecklist(file, null)).toBe(file);
    const set = setChecklist(file, [{ id: 'x', defId: 'trend', params: {} }]);
    expect(set.settings.checklist).toHaveLength(1);
    expect(setChecklist(set, null).settings).not.toHaveProperty('checklist');
    expect(setChecklist(file, Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, defId: 'trend', params: {} }))).settings.checklist).toHaveLength(30);
  });
});
