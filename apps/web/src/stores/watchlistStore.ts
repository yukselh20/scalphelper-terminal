import { toBinanceSymbol, type MarketFilter, type SymbolInfo, type SymbolList, type WatchRow } from '@scalphelper/shared';
import { create } from 'zustand';
import { sortRows, type SortDir, type SortKey } from '../lib/sortRows';

interface WatchlistState {
  rows: Record<string, WatchRow>;
  symbols: Record<string, SymbolInfo>;
  sort: { key: SortKey; dir: SortDir };
  search: string;
  /** A temporary sort of the viewed user list; null = the pasted order. Not saved. */
  listSort: { key: SortKey; dir: SortDir } | null;
  oiWindowMin: number;
  /**
   * Row ids in the order they had when arrow stepping began. While set, rows keep these positions
   * (their values still update), so "next" stays predictable although prices move every second.
   */
  frozenOrder: string[] | null;
  /** Row the highlight is on while an arrow key is held; null = the active tab's coin. */
  highlightId: string | null;
  /** Coin the server is asked to keep warm: the likely next one. */
  preloadTarget: string | null;
  /**
   * The active coin, removed from the viewed list, with the stepping order it was removed from:
   * the next arrow press goes on from where it was rather than from the top.
   */
  removedActive: { id: string; order: string[] } | null;
  /** Applies one server message in a single state update (the server sends about one per second). */
  applyBatch(snapshot: boolean, rows: WatchRow[]): void;
  setSymbols(list: SymbolInfo[]): void;
  setSort(key: SortKey): void;
  /** Same toggle rule as setSort; null goes back to the pasted order. Releases the frozen order. */
  setListSort(key: SortKey | null): void;
  setSearch(text: string): void;
  setOiWindowMin(minutes: number): void;
  freezeOrder(ids: string[]): void;
  releaseOrder(): void;
  setHighlight(id: string | null): void;
  setPreloadTarget(id: string | null): void;
  setRemovedActive(removed: { id: string; order: string[] } | null): void;
  reset(): void;
}

const initial = {
  rows: {} as Record<string, WatchRow>,
  symbols: {} as Record<string, SymbolInfo>,
  sort: { key: 'volUsd' as SortKey, dir: 'desc' as SortDir },
  search: '',
  listSort: null as { key: SortKey; dir: SortDir } | null,
  oiWindowMin: 15,
  frozenOrder: null as string[] | null,
  highlightId: null as string | null,
  preloadTarget: null as string | null,
  removedActive: null as { id: string; order: string[] } | null,
};

/** The same key flips the direction; a new key starts A→Z for the symbol, largest first otherwise. */
const toggled = (current: { key: SortKey; dir: SortDir } | null, key: SortKey): SortDir => {
  if (current?.key === key) return current.dir === 'asc' ? 'desc' : 'asc';
  return key === 'symbol' ? 'asc' : 'desc';
};

export const useWatchlistStore = create<WatchlistState>((set) => ({
  ...initial,
  applyBatch: (snapshot, rows) =>
    set((state) => {
      const next = snapshot ? {} : { ...state.rows };
      for (const row of rows) next[row.id] = row;
      return { rows: next };
    }),
  setSymbols: (list) => set({ symbols: Object.fromEntries(list.map((s) => [s.id, s])) }),
  // The user asked for a different order or a different list: the freeze has served its purpose.
  setSort: (key) => set((state) => ({ sort: { key, dir: toggled(state.sort, key) }, frozenOrder: null })),
  setListSort: (key) =>
    set((state) => {
      if (key === null) return { listSort: null, frozenOrder: null };
      return { listSort: { key, dir: toggled(state.listSort, key) }, frozenOrder: null };
    }),
  setSearch: (search) => set({ search, frozenOrder: null }),
  setOiWindowMin: (oiWindowMin) => set({ oiWindowMin }),
  freezeOrder: (ids) => set({ frozenOrder: ids }),
  releaseOrder: () => set((state) => (state.frozenOrder ? { frozenOrder: null } : state)),
  setHighlight: (highlightId) => set((state) => (state.highlightId === highlightId ? state : { highlightId })),
  setPreloadTarget: (preloadTarget) => set((state) => (state.preloadTarget === preloadTarget ? state : { preloadTarget })),
  setRemovedActive: (removedActive) => set({ removedActive }),
  reset: () => set({ ...initial }),
}));

type RowsInput = Pick<WatchlistState, 'rows' | 'sort' | 'search'> & Partial<Pick<WatchlistState, 'symbols' | 'frozenOrder'>> & { marketFilter?: MarketFilter };

/** The rows to show: filtered by market and search, then sorted, or in the frozen order while stepping. */
export function selectVisibleRows(state: RowsInput): WatchRow[] {
  const needle = state.search.trim().toLowerCase();
  const filter = state.marketFilter ?? 'all';
  let rows = Object.values(state.rows);
  if (filter !== 'all') {
    // A row without details yet is a brand-new listing; those are crypto until Binance says otherwise.
    rows = rows.filter((row) => (state.symbols?.[row.id]?.kind ?? 'crypto') === filter);
  }
  // Match what is shown (BTCUSDT), not the internal id (BTCUSDT_PERP).
  if (needle) rows = rows.filter((row) => toBinanceSymbol(row.id).toLowerCase().includes(needle));
  return applyFrozen(sortRows(rows, state.sort.key, state.sort.dir), state.frozenOrder);
}

/** Puts the ids of `frozen` first, in that order; the rest follow as they were. */
function applyFrozen<T extends { id: string }>(items: T[], frozen: string[] | null | undefined): T[] {
  if (!frozen) return items;
  const byId = new Map(items.map((item) => [item.id, item]));
  const out: T[] = [];
  for (const id of frozen) {
    const item = byId.get(id);
    if (!item) continue;
    out.push(item);
    byId.delete(id);
  }
  return [...out, ...byId.values()];
}

export interface ListItem {
  id: string;
  /** Null until the backend has sent the symbol's values (or when Binance no longer lists it). */
  row: WatchRow | null;
  /** False when Binance no longer lists the symbol. True while the symbol list has not arrived. */
  listed: boolean;
}

type ListRowsInput = Pick<WatchlistState, 'rows' | 'symbols' | 'listSort' | 'frozenOrder'>;

/**
 * The rows of a user list: the pasted order, or the temporary sort (symbols without values last),
 * or the frozen order while stepping. The market filter and the search box do not apply.
 */
export function selectListRows(state: ListRowsInput, list: SymbolList): ListItem[] {
  const known = Object.keys(state.symbols).length > 0;
  const items: ListItem[] = list.symbols.map((id) => ({ id, row: state.rows[id] ?? null, listed: !known || id in state.symbols }));
  let ordered = items;
  if (state.listSort) {
    const withRow = items.filter((item) => item.row !== null);
    const byId = new Map(withRow.map((item) => [item.id, item]));
    const sorted = sortRows(withRow.map((item) => item.row!), state.listSort.key, state.listSort.dir).map((r) => byId.get(r.id)!);
    ordered = [...sorted, ...items.filter((item) => item.row === null)];
  }
  return applyFrozen(ordered, state.frozenOrder);
}

/** What arrow stepping walks through in a user list: its rows as shown, without delisted symbols. */
export function selectListOrder(state: ListRowsInput, list: SymbolList): string[] {
  return selectListRows(state, list)
    .filter((item) => item.listed)
    .map((item) => item.id);
}

/** Ids in a batch that we have no symbol details for (a new listing): their decimals would be wrong. */
export function unknownSymbolIds(state: Pick<WatchlistState, 'symbols'>, rows: WatchRow[]): string[] {
  return rows.filter((row) => !(row.id in state.symbols)).map((row) => row.id);
}
