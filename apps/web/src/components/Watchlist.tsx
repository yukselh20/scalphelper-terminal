import type { MarketFilter } from '@scalphelper/shared';
import { useMemo } from 'react';
import { selectVisibleRows, useWatchlistStore } from '../stores/watchlistStore';
import { WatchTable } from './WatchTable';

interface Props {
  /** The active tab's coin. */
  selectedId: string;
  /** Click: load the coin into the active tab. */
  onSelect: (id: string) => void;
  /** Ctrl+click or middle-click: open the coin in a tab of its own. */
  onOpenTab?: (id: string) => void;
  marketFilter?: MarketFilter;
  onMarketFilter?: (filter: MarketFilter) => void;
  now?: () => number;
}

const FILTERS: { id: MarketFilter; label: string }[] = [
  { id: 'crypto', label: 'Crypto' },
  { id: 'tradfi', label: 'TradFi' },
  { id: 'all', label: 'All' },
];
const noop = () => {};

/** The full futures watchlist: market filter, search, and the table. */
export function Watchlist({ selectedId, onSelect, onOpenTab, marketFilter = 'all', onMarketFilter, now = Date.now }: Props) {
  const rows = useWatchlistStore((s) => s.rows);
  const symbols = useWatchlistStore((s) => s.symbols);
  const sort = useWatchlistStore((s) => s.sort);
  const search = useWatchlistStore((s) => s.search);
  const frozenOrder = useWatchlistStore((s) => s.frozenOrder);
  const highlightId = useWatchlistStore((s) => s.highlightId);
  const setSort = useWatchlistStore((s) => s.setSort);
  const setSearch = useWatchlistStore((s) => s.setSearch);

  const visible = useMemo(() => selectVisibleRows({ rows, sort, search, symbols, marketFilter, frozenOrder }), [rows, sort, search, symbols, marketFilter, frozenOrder]);
  const items = useMemo(() => visible.map((row) => ({ id: row.id, row, listed: true })), [visible]);

  return (
    <section className="watchlist">
      <header className="wl-toolbar">
        <span className="wl-title">Futures</span>
        <span className="wl-count">{visible.length}</span>
        {onMarketFilter && (
          <div className="seg" role="group" aria-label="Market">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" className={f.id === marketFilter ? 'active' : ''} aria-pressed={f.id === marketFilter} onClick={() => onMarketFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
        )}
        <input type="search" role="searchbox" aria-label="Search symbols" placeholder="Search symbol" value={search} onChange={(e) => setSearch(e.target.value)} />
      </header>
      <WatchTable
        ariaLabel="Futures watchlist"
        items={items}
        markedId={highlightId ?? selectedId}
        sort={sort}
        onSort={setSort}
        onSelect={onSelect}
        onOpenTab={onOpenTab ?? noop}
        emptyText={search.trim() ? `No symbols match "${search.trim()}".` : 'Waiting for market data…'}
        now={now}
      />
    </section>
  );
}
