import { toBinanceSymbol, type SymbolInfo, type WatchRow } from '@scalphelper/shared';
import { create } from 'zustand';
import { sortRows, type SortDir, type SortKey } from '../lib/sortRows';

interface WatchlistState {
  rows: Record<string, WatchRow>;
  symbols: Record<string, SymbolInfo>;
  sort: { key: SortKey; dir: SortDir };
  search: string;
  oiWindowMin: number;
  /** Applies one server message in a single state update (the server sends about one per second). */
  applyBatch(snapshot: boolean, rows: WatchRow[]): void;
  setSymbols(list: SymbolInfo[]): void;
  setSort(key: SortKey): void;
  setSearch(text: string): void;
  setOiWindowMin(minutes: number): void;
  reset(): void;
}

const initial = {
  rows: {} as Record<string, WatchRow>,
  symbols: {} as Record<string, SymbolInfo>,
  sort: { key: 'volUsd' as SortKey, dir: 'desc' as SortDir },
  search: '',
  oiWindowMin: 15,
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
  setSort: (key) =>
    set((state) => {
      if (state.sort.key === key) return { sort: { key, dir: state.sort.dir === 'asc' ? 'desc' : 'asc' } };
      return { sort: { key, dir: key === 'symbol' ? 'asc' : 'desc' } };
    }),
  setSearch: (search) => set({ search }),
  setOiWindowMin: (oiWindowMin) => set({ oiWindowMin }),
  reset: () => set({ ...initial }),
}));

export function selectVisibleRows(state: Pick<WatchlistState, 'rows' | 'sort' | 'search'>): WatchRow[] {
  const needle = state.search.trim().toLowerCase();
  const all = Object.values(state.rows);
  // Match what is shown (BTCUSDT), not the internal id (BTCUSDT_PERP).
  const filtered = needle ? all.filter((row) => toBinanceSymbol(row.id).toLowerCase().includes(needle)) : all;
  return sortRows(filtered, state.sort.key, state.sort.dir);
}

/** Ids in a batch that we have no symbol details for (a new listing): their decimals would be wrong. */
export function unknownSymbolIds(state: Pick<WatchlistState, 'symbols'>, rows: WatchRow[]): string[] {
  return rows.filter((row) => !(row.id in state.symbols)).map((row) => row.id);
}
