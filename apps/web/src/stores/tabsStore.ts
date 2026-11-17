import * as model from '@scalphelper/shared';
import type { ChecklistRow, MarketFilter, Pane, Params, Settings, Tab, TimeframeId, Workspace, WorkspaceFile } from '@scalphelper/shared';
import { createStore, useStore, type StoreApi } from 'zustand';
import { buildCoinPath, parseCoinPath } from '../lib/route';
import { switchTiming } from '../lib/switchTiming';
import { selectListOrder, useWatchlistStore } from './watchlistStore';

export interface TabsState {
  /** Everything that is saved: layouts, lists, settings. */
  file: WorkspaceFile;
  /** The active layout as the 2a workspace; the same object until its tabs, active tab or settings change. */
  workspace: Workspace;
  /** False until the saved workspace has arrived (hydrate). */
  loaded: boolean;
  /**
   * Goes up by one each time the whole file is replaced from outside (an import, or the saved file
   * after a conflict): the dock restores its arrangement.
   */
  replacements: number;
  /** Tab ids, most recently active first. Decides which inactive tabs stay warm longest. */
  recentTabIds: string[];
  activeTab(): Tab;
  /** Loads a coin into the active tab. `replace` keeps arrow stepping out of the browser history. */
  loadCoin(symbolId: string, options?: { replace?: boolean }): void;
  openTab(symbolId: string): void;
  newTab(): void;
  closeTab(tabId: string): void;
  activateTab(tabId: string): void;
  addPane(): void;
  removePane(paneId: string): void;
  setPaneTf(paneId: string, tf: TimeframeId): void;
  addIndicator(paneId: string, defId: string): void;
  removeIndicator(paneId: string, instanceId: string): void;
  updateIndicator(paneId: string, instanceId: string, patch: { params?: Params; visible?: boolean }): void;
  moveIndicator(paneId: string, instanceId: string, dir: -1 | 1): void;
  setMarketFilter(filter: MarketFilter): void;
  /** Re-reads the URL (browser back / forward). */
  syncFromLocation(): void;
  /** Replaces everything with a saved file (then the URL's coin is applied). Does not report a change. */
  hydrate(file: WorkspaceFile): void;
  /** The rev the server gave a save. Does not report a change. */
  setRev(rev: number): void;
  /** Import: the whole file is replaced, keeping the current rev, and saved. */
  replaceFile(file: WorkspaceFile): void;
  /** The dock library's arrangement of the active layout. */
  setDock(dock: unknown): void;
  addReferencePanel(): void;
  /** Not the coin tabs nor the lists. */
  closePanel(panelId: string): void;
  restorePanel(kind: 'marketOverview' | 'news' | 'alerts'): void;
  /** Only from the reference panel's own header: lists, clicks and stepping never change it. */
  setReferenceSymbol(panelId: string, symbolId: string): void;
  /** 'futures' or a list id. Also drops the temporary sort and the frozen order. */
  setActiveList(listId: string): void;
  /** A new list, which becomes the viewed one. An error sentence, or null. */
  createList(name: string): string | null;
  renameList(listId: string, name: string): string | null;
  deleteList(listId: string): void;
  /** Parses pasted text against the symbol list and appends what it found. */
  pasteIntoList(listId: string, text: string): { added: number; notFound: string[] };
  removeFromList(listId: string, symbolId: string): void;
  clearList(listId: string): void;
  /** Measured like a tab switch. */
  activateLayout(layoutId: string): void;
  /** Copies the active layout under a new name and switches to it. An error sentence, or null. */
  saveLayoutAs(name: string): string | null;
  renameLayout(layoutId: string, name: string): string | null;
  /** Not the last layout. */
  deleteLayout(layoutId: string): void;
  /** The active tab's panes become the panes of new tabs. */
  saveTemplate(): void;
  /** New tabs get the built-in four panes again. */
  resetTemplate(): void;
  /** The checklist's rows; null goes back to the default rows. */
  setChecklist(rows: ChecklistRow[] | null): void;
}

/** The checklist rows to show: the saved ones, else the defaults. */
export function checklistRows(settings: Settings): ChecklistRow[] {
  return settings.checklist ?? model.defaultChecklist();
}

export const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function recent(ws: Workspace, previous: string[]): string[] {
  const live = new Set(ws.tabs.map((t) => t.id));
  const rest = [...previous.filter((id) => id !== ws.activeTabId && live.has(id)), ...ws.tabs.map((t) => t.id).filter((id) => id !== ws.activeTabId && !previous.includes(id))];
  return [ws.activeTabId, ...rest];
}

/** The view of the active layout, reusing `previous` when nothing it holds has changed. */
function viewOf(file: WorkspaceFile, previous: Workspace | null): Workspace {
  const next = model.workspaceOf(file);
  if (previous && previous.tabs === next.tabs && previous.activeTabId === next.activeTabId && previous.settings === next.settings) return previous;
  return next;
}

const withUrlCoin = (file: WorkspaceFile): WorkspaceFile => {
  const fromUrl = parseCoinPath(window.location.pathname);
  return fromUrl ? model.withWorkspace(file, (ws) => model.loadCoin(ws, fromUrl.symbolId)) : file;
};

/** `onChange` is called once for every change that should be saved. */
export function createTabsStore(opts: { onChange(): void }): StoreApi<TabsState> {
  return createStore<TabsState>((set, get) => {
    /** Applies a change to the file; the URL, the switch measurement and onChange follow when something really changed. */
    const applyFile = (fn: (file: WorkspaceFile) => WorkspaceFile, history: 'push' | 'replace' = 'push', timing: 'auto' | 'tab' = 'auto') => {
      const beforeFile = get().file;
      const afterFile = fn(beforeFile);
      if (afterFile === beforeFile) return;
      const before = get().workspace;
      const after = viewOf(afterFile, before);
      if (after !== before) {
        // Started before the state changes, so the measurement includes the render it causes.
        const shown = model.activeTab(after);
        if (timing === 'tab' || after.activeTabId !== before.activeTabId) switchTiming.begin('tab', shown.symbolId, shown.panes.map((p) => p.id));
        else if (shown.symbolId !== model.activeTab(before).symbolId) switchTiming.begin('coin', shown.symbolId, shown.panes.map((p) => p.id));
      }
      set({ file: afterFile, workspace: after, recentTabIds: after === before ? get().recentTabIds : recent(after, get().recentTabIds) });
      const coin = model.activeTab(after).symbolId;
      if (coin !== model.activeTab(before).symbolId) {
        const path = buildCoinPath(coin);
        if (window.location.pathname !== path) {
          // The query string is kept: it carries switches such as ?perf=1.
          const url = path + window.location.search;
          if (history === 'replace') window.history.replaceState(null, '', url);
          else window.history.pushState(null, '', url);
        }
      }
      opts.onChange();
    };
    const apply = (fn: (ws: Workspace) => Workspace, history: 'push' | 'replace' = 'push') => applyFile((file) => model.withWorkspace(file, fn), history);
    /** A pane action: on a reference panel's pane when `paneId` is one, else on the coin tabs. */
    const onPane = (paneId: string, fn: (pane: Pane) => Pane, onTabs: (ws: Workspace) => Workspace) => {
      const isReference = model.activeLayout(get().file).state.reference.some((r) => r.pane.id === paneId);
      if (isReference) applyFile((f) => model.mapReferencePane(f, paneId, fn));
      else apply(onTabs);
    };

    const file = withUrlCoin(model.defaultWorkspaceFile(newId));
    const workspace = model.workspaceOf(file);

    return {
      file,
      workspace,
      loaded: false,
      replacements: 0,
      recentTabIds: recent(workspace, []),
      activeTab: () => model.activeTab(get().workspace),
      loadCoin: (symbolId, options) => apply((ws) => model.loadCoin(ws, symbolId), options?.replace ? 'replace' : 'push'),
      openTab: (symbolId) => apply((ws) => model.openTab(ws, symbolId, newId)),
      newTab: () => apply((ws) => model.newTab(ws, newId)),
      closeTab: (tabId) => apply((ws) => model.closeTab(ws, tabId), 'replace'),
      activateTab: (tabId) => apply((ws) => model.activateTab(ws, tabId), 'replace'),
      addPane: () => apply((ws) => model.addPane(ws, newId)),
      removePane: (paneId) => apply((ws) => model.removePane(ws, paneId)),
      setPaneTf: (paneId, tf) => onPane(paneId, (p) => model.paneOps.setTf(p, tf), (ws) => model.setPaneTf(ws, paneId, tf)),
      addIndicator: (paneId, defId) => onPane(paneId, (p) => model.paneOps.addIndicator(p, defId, newId), (ws) => model.addIndicator(ws, paneId, defId, newId)),
      removeIndicator: (paneId, instanceId) => onPane(paneId, (p) => model.paneOps.removeIndicator(p, instanceId), (ws) => model.removeIndicator(ws, paneId, instanceId)),
      updateIndicator: (paneId, instanceId, patch) =>
        onPane(paneId, (p) => model.paneOps.updateIndicator(p, instanceId, patch), (ws) => model.updateIndicator(ws, paneId, instanceId, patch)),
      moveIndicator: (paneId, instanceId, dir) => onPane(paneId, (p) => model.paneOps.moveIndicator(p, instanceId, dir), (ws) => model.moveIndicator(ws, paneId, instanceId, dir)),
      setMarketFilter: (filter) => apply((ws) => model.setMarketFilter(ws, filter)),
      syncFromLocation: () => {
        const parsed = parseCoinPath(window.location.pathname);
        if (parsed) apply((ws) => model.loadCoin(ws, parsed.symbolId), 'replace');
      },
      hydrate: (saved) => {
        const next = withUrlCoin(saved);
        const ws = model.workspaceOf(next);
        set({ file: next, workspace: ws, loaded: true, replacements: get().replacements + 1, recentTabIds: recent(ws, get().recentTabIds) });
      },
      setRev: (rev) => {
        if (get().file.rev !== rev) set({ file: { ...get().file, rev } });
      },
      replaceFile: (imported) => {
        applyFile((current) => ({ ...imported, rev: current.rev }));
        set({ replacements: get().replacements + 1 });
      },
      setDock: (dock) => applyFile((f) => model.setDock(f, dock)),
      addReferencePanel: () => applyFile((f) => model.addReferencePanel(f, newId)),
      closePanel: (panelId) => applyFile((f) => model.closePanel(f, panelId)),
      restorePanel: (kind) => applyFile((f) => model.restorePanel(f, kind)),
      setReferenceSymbol: (panelId, symbolId) => applyFile((f) => model.setReferenceSymbol(f, panelId, symbolId)),
      setActiveList: (listId) => {
        applyFile((f) => model.setActiveList(f, listId));
        useWatchlistStore.getState().setListSort(null);
      },
      createList: (name) => {
        const result = model.addList(get().file, name, newId);
        if ('error' in result) return result.error;
        applyFile(() => result);
        useWatchlistStore.getState().setListSort(null);
        return null;
      },
      renameList: (listId, name) => {
        const result = model.renameList(get().file, listId, name);
        if ('error' in result) return result.error;
        applyFile(() => result);
        return null;
      },
      deleteList: (listId) => {
        const viewed = get().file.activeListId;
        applyFile((f) => model.deleteList(f, listId));
        if (get().file.activeListId !== viewed) useWatchlistStore.getState().setListSort(null);
      },
      pasteIntoList: (listId, text) => {
        const { ids, notFound } = model.parseSymbolPaste(text, Object.values(useWatchlistStore.getState().symbols));
        const before = get().file.lists.find((l) => l.id === listId)?.symbols.length ?? 0;
        applyFile((f) => model.appendToList(f, listId, ids));
        const after = get().file.lists.find((l) => l.id === listId)?.symbols.length ?? 0;
        return { added: after - before, notFound };
      },
      removeFromList: (listId, symbolId) => {
        const { file } = get();
        const list = file.lists.find((l) => l.id === listId);
        if (list && listId === file.activeListId && symbolId === model.activeTab(get().workspace).symbolId) {
          useWatchlistStore.getState().setRemovedActive({ id: symbolId, order: selectListOrder(useWatchlistStore.getState(), list) });
        }
        applyFile((f) => model.removeFromList(f, listId, symbolId));
      },
      clearList: (listId) => applyFile((f) => model.clearList(f, listId)),
      activateLayout: (layoutId) => applyFile((f) => model.activateLayout(f, layoutId), 'replace', 'tab'),
      saveLayoutAs: (name) => {
        const result = model.saveLayoutAs(get().file, name, newId);
        if ('error' in result) return result.error;
        applyFile(() => result, 'replace', 'tab');
        return null;
      },
      renameLayout: (layoutId, name) => {
        const result = model.renameLayout(get().file, layoutId, name);
        if ('error' in result) return result.error;
        applyFile(() => result);
        return null;
      },
      deleteLayout: (layoutId) => applyFile((f) => model.deleteLayout(f, layoutId), 'replace', 'tab'),
      saveTemplate: () => applyFile((f) => model.setTemplate(f, model.activeTab(get().workspace).panes, newId)),
      resetTemplate: () => applyFile((f) => model.setTemplate(f, null, newId)),
      setChecklist: (rows) => applyFile((f) => model.setChecklist(f, rows)),
    };
  });
}

// The app's store. Its changes go to whoever saves the workspace (App installs workspaceSync).
let changeListener = () => {};
export function onWorkspaceChange(listener: () => void): void {
  changeListener = listener;
}
export const tabsStore = createTabsStore({ onChange: () => changeListener() });

export function useTabsStore<T>(selector: (state: TabsState) => T): T {
  return useStore(tabsStore, selector);
}
