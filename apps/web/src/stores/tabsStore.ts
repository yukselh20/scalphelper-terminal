import * as model from '@scalphelper/shared';
import type { MarketFilter, Params, Tab, TimeframeId, Workspace } from '@scalphelper/shared';
import { createStore, useStore, type StoreApi } from 'zustand';
import { buildCoinPath, parseCoinPath } from '../lib/route';
import { switchTiming } from '../lib/switchTiming';
import { localWorkspaceStorage, type WorkspaceStorage } from '../lib/workspaceStorage';

export interface TabsState {
  workspace: Workspace;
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
}

const SAVE_DELAY_MS = 300;

const newId = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function recent(ws: Workspace, previous: string[]): string[] {
  const live = new Set(ws.tabs.map((t) => t.id));
  const rest = [...previous.filter((id) => id !== ws.activeTabId && live.has(id)), ...ws.tabs.map((t) => t.id).filter((id) => id !== ws.activeTabId && !previous.includes(id))];
  return [ws.activeTabId, ...rest];
}

export function createTabsStore(storage: WorkspaceStorage): StoreApi<TabsState> {
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  return createStore<TabsState>((set, get) => {
    /** Applies a model change; saves and updates the URL only when something really changed. */
    const apply = (fn: (ws: Workspace) => Workspace, history: 'push' | 'replace' = 'push') => {
      const before = get().workspace;
      const after = fn(before);
      if (after === before) return;
      // Started before the state changes, so the measurement includes the render it causes.
      const shown = model.activeTab(after);
      if (after.activeTabId !== before.activeTabId) switchTiming.begin('tab', shown.symbolId, shown.panes.map((p) => p.id));
      else if (shown.symbolId !== model.activeTab(before).symbolId) switchTiming.begin('coin', shown.symbolId, shown.panes.map((p) => p.id));
      set({ workspace: after, recentTabIds: recent(after, get().recentTabIds) });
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
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        storage.save(get().workspace);
      }, SAVE_DELAY_MS);
    };

    let workspace = storage.load() ?? model.defaultWorkspace(newId);
    const fromUrl = parseCoinPath(window.location.pathname);
    if (fromUrl) workspace = model.loadCoin(workspace, fromUrl.symbolId);

    return {
      workspace,
      recentTabIds: recent(workspace, []),
      activeTab: () => model.activeTab(get().workspace),
      loadCoin: (symbolId, options) => apply((ws) => model.loadCoin(ws, symbolId), options?.replace ? 'replace' : 'push'),
      openTab: (symbolId) => apply((ws) => model.openTab(ws, symbolId, newId)),
      newTab: () => apply((ws) => model.newTab(ws, newId)),
      closeTab: (tabId) => apply((ws) => model.closeTab(ws, tabId), 'replace'),
      activateTab: (tabId) => apply((ws) => model.activateTab(ws, tabId), 'replace'),
      addPane: () => apply((ws) => model.addPane(ws, newId)),
      removePane: (paneId) => apply((ws) => model.removePane(ws, paneId)),
      setPaneTf: (paneId, tf) => apply((ws) => model.setPaneTf(ws, paneId, tf)),
      addIndicator: (paneId, defId) => apply((ws) => model.addIndicator(ws, paneId, defId, newId)),
      removeIndicator: (paneId, instanceId) => apply((ws) => model.removeIndicator(ws, paneId, instanceId)),
      updateIndicator: (paneId, instanceId, patch) => apply((ws) => model.updateIndicator(ws, paneId, instanceId, patch)),
      moveIndicator: (paneId, instanceId, dir) => apply((ws) => model.moveIndicator(ws, paneId, instanceId, dir)),
      setMarketFilter: (filter) => apply((ws) => model.setMarketFilter(ws, filter)),
      syncFromLocation: () => {
        const parsed = parseCoinPath(window.location.pathname);
        if (parsed) apply((ws) => model.loadCoin(ws, parsed.symbolId), 'replace');
      },
    };
  });
}

/** The app's workspace, kept in this browser's localStorage in Milestone 2a. */
export const tabsStore = createTabsStore(localWorkspaceStorage);

export function useTabsStore<T>(selector: (state: TabsState) => T): T {
  return useStore(tabsStore, selector);
}
