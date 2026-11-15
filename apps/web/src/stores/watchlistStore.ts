import { toBinanceSymbol, type MarketFilter, type SymbolInfo, type WatchRow } from '@scalphelper/shared';
import { create } from 'zustand';
import { sortRows, type SortDir, type SortKey } from '../lib/sortRows';

interface WatchlistState {
  rows: Record<string, WatchRow>;
  symbols: Record<string, SymbolInfo>;
  sort: { key: SortKey; dir: SortDir };
  search: string;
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
  /** Applies one server message in a single state update (the server sends about one per second). */
  applyBatch(snapshot: boolean, rows: WatchRow[]): void;
  setSymbols(list: SymbolInfo[]): void;
  setSort(key: SortKey): void;
  setSearch(text: string): void;
  setOiWindowMin(minutes: number): void;
  freezeOrder(ids: string[]): void;
  releaseOrder(): void;
  setHighlight(id: string | null): void;
  setPreloadTarget(id: string | null): void;
  reset(): void;
}

const initial = {
  rows: {} as Record<string, WatchRow>,
  symbols: {} as Record<string, SymbolInfo>,
  sort: { key: 'volUsd' as SortKey, dir: 'desc' as SortDir },
  search: '',
  oiWindowMin: 15,
  frozenOrder: null as string[] | null,
  highlightId: null as string | null,
  preloadTarget: null as string | null,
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
  setSort: (key) =>
    set((state) => {
      if (state.sort.key === key) return { sort: { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' }, frozenOrder: null };
      return { sort: { key, dir: key === 'symbol' ? 'asc' : 'desc' }, frozenOrder: null };
    }),
  setSearch: (search) => set({ search, frozenOrder: null }),
  setOiWindowMin: (oiWindowMin) => set({ oiWindowMin }),
  freezeOrder: (ids) => set({ frozenOrder: ids }),
  releaseOrder: () => set((state) => (state.frozenOrder ? { frozenOrder: null } : state)),
  setHighlight: (highlightId) => set((state) => (state.highlightId === highlightId ? state : { highlightId })),
  setPreloadTarget: (preloadTarget) => set((state) => (state.preloadTarget === preloadTarget ? state : { preloadTarget })),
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
  const sorted = sortRows(rows, state.sort.key, state.sort.dir);
  if (!state.frozenOrder) return sorted;
  const byId = new Map(sorted.map((row) => [row.id, row]));
  const out: WatchRow[] = [];
  for (const id of state.frozenOrder) {
    const row = byId.get(id);
    if (!row) continue;
    out.push(row);
    byId.delete(id);
  }
  return [...out, ...byId.values()];
}

/** Ids in a batch that we have no symbol details for (a new listing): their decimals would be wrong. */
export function unknownSymbolIds(state: Pick<WatchlistState, 'symbols'>, rows: WatchRow[]): string[] {
  return rows.filter((row) => !(row.id in state.symbols)).map((row) => row.id);
}
