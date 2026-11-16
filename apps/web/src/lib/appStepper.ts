import { FUTURES_LIST_ID, type MarketFilter } from '@scalphelper/shared';
import type { StoreApi } from 'zustand';
import type { TabsState } from '../stores/tabsStore';
import { selectListOrder, selectVisibleRows, useWatchlistStore } from '../stores/watchlistStore';
import { createStepper } from './stepping';

/**
 * Connects arrow stepping and watchlist clicks to the two stores: the list (order, highlight,
 * freeze, pre-load target) lives in the watchlist store, the coin of the active tab and the
 * market filter in the tabs store.
 */
export function createAppStepper(tabs: StoreApi<TabsState>) {
  const watch = () => useWatchlistStore.getState();
  /** Ids of the rows of the viewed list, in the order shown; delisted symbols of a user list left out. */
  const visibleIds = (): string[] => {
    const s = watch();
    const { file } = tabs.getState();
    const list = file.activeListId === FUTURES_LIST_ID ? undefined : file.lists.find((l) => l.id === file.activeListId);
    if (list) return selectListOrder(s, list);
    return selectVisibleRows({ rows: s.rows, sort: s.sort, search: s.search, symbols: s.symbols, frozenOrder: s.frozenOrder, marketFilter: tabs.getState().workspace.settings.marketFilter }).map((row) => row.id);
  };

  const stepper = createStepper({
    order: visibleIds,
    activeId: () => tabs.getState().activeTab().symbolId,
    highlightId: () => watch().highlightId,
    setHighlight: (id) => watch().setHighlight(id),
    // Steps replace the URL: fifty steps must not be fifty presses of the back button.
    load: (id) => tabs.getState().loadCoin(id, { replace: true }),
    setPreloadTarget: (id) => watch().setPreloadTarget(id),
    freeze: () => watch().freezeOrder(visibleIds()),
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
