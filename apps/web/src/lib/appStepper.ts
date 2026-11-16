import { FUTURES_LIST_ID, type MarketFilter } from '@scalphelper/shared';
import type { StoreApi } from 'zustand';
import type { TabsState } from '../stores/tabsStore';
import { selectListOrder, selectListRows, selectVisibleRows, useWatchlistStore } from '../stores/watchlistStore';
import { createStepper } from './stepping';

/**
 * Connects arrow stepping and watchlist clicks to the two stores: the list (order, highlight,
 * freeze, pre-load target) lives in the watchlist store, the coin of the active tab and the
 * market filter in the tabs store.
 */
export function createAppStepper(tabs: StoreApi<TabsState>) {
  const watch = () => useWatchlistStore.getState();
  const viewedList = () => {
    const { file } = tabs.getState();
    return file.activeListId === FUTURES_LIST_ID ? undefined : file.lists.find((l) => l.id === file.activeListId);
  };
  const futuresIds = (): string[] => {
    const s = watch();
    return selectVisibleRows({ rows: s.rows, sort: s.sort, search: s.search, symbols: s.symbols, frozenOrder: s.frozenOrder, marketFilter: tabs.getState().workspace.settings.marketFilter }).map((row) => row.id);
  };
  /** Ids of the rows of the viewed list, in the order shown; delisted symbols of a user list left out. */
  const visibleIds = (): string[] => {
    const list = viewedList();
    return list ? selectListOrder(watch(), list) : futuresIds();
  };
  /** Every row shown, delisted ones too, so that none of them moves while the order is frozen. */
  const shownIds = (): string[] => {
    const list = viewedList();
    return list ? selectListRows(watch(), list).map((item) => item.id) : futuresIds();
  };

  const stepper = createStepper({
    order: visibleIds,
    activeId: () => tabs.getState().activeTab().symbolId,
    highlightId: () => watch().highlightId,
    setHighlight: (id) => watch().setHighlight(id),
    // Steps replace the URL: fifty steps must not be fifty presses of the back button.
    load: (id) => tabs.getState().loadCoin(id, { replace: true }),
    stepFromMissing: (id, dir) => {
      const removed = watch().removedActive;
      if (!removed || removed.id !== id || !viewedList()) return undefined;
      const now = new Set(visibleIds());
      const at = removed.order.indexOf(id);
      for (let i = at + dir; i >= 0 && i < removed.order.length; i += dir) if (now.has(removed.order[i]!)) return removed.order[i]!;
      return null;
    },
    setPreloadTarget: (id) => watch().setPreloadTarget(id),
    freeze: () => watch().freezeOrder(shownIds()),
    release: () => watch().releaseOrder(),
    isFrozen: () => watch().frozenOrder !== null,
  });

  return {
    stepper,
    /** A row was clicked. */
    select(id: string): void {
      tabs.getState().loadCoin(id);
      stepper.clicked(id);
    },
    /** A row was Ctrl+clicked or middle-clicked. */
    openTab(id: string): void {
      tabs.getState().openTab(id);
    },
    /** A different list was asked for, so a frozen order has served its purpose. */
    setMarketFilter(filter: MarketFilter): void {
      tabs.getState().setMarketFilter(filter);
      watch().releaseOrder();
    },
  };
}

export type AppStepper = ReturnType<typeof createAppStepper>;
