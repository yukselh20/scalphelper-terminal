import type { WatchRow } from '@scalphelper/shared';

export type SortKey = 'symbol' | 'price' | 'chgPct' | 'volUsd' | 'fundingRate' | 'oiUsd' | 'oiChgPct';
export type SortDir = 'asc' | 'desc';

/** Returns a sorted copy. Rows without a value always go last; equal rows keep their order. */
export function sortRows(rows: WatchRow[], key: SortKey, dir: SortDir): WatchRow[] {
  const sign = dir === 'asc' ? 1 : -1;
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      if (key === 'symbol') return sign * a.row.id.localeCompare(b.row.id) || a.index - b.index;
      const x = a.row[key];
      const y = b.row[key];
      if (x == null && y == null) return a.index - b.index;
      if (x == null) return 1;
      if (y == null) return -1;
      return sign * (x - y) || a.index - b.index;
    })
    .map((entry) => entry.row);
}
