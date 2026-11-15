import { formatCompact, formatCountdown, formatPct, formatPrice, toBinanceSymbol, type MarketFilter, type WatchRow } from '@scalphelper/shared';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useRef } from 'react';
import type { SortKey } from '../lib/sortRows';
import { useNow } from '../lib/useNow';
import { selectVisibleRows, useWatchlistStore } from '../stores/watchlistStore';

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

const ROW_HEIGHT = 28;
const tone = (value: number | null) => (value == null || value === 0 ? '' : value > 0 ? 'up' : 'down');
const FILTERS: { id: MarketFilter; label: string }[] = [
  { id: 'crypto', label: 'Crypto' },
  { id: 'tradfi', label: 'TradFi' },
  { id: 'all', label: 'All' },
];

export function Watchlist({ selectedId, onSelect, onOpenTab, marketFilter = 'all', onMarketFilter, now = Date.now }: Props) {
  const rows = useWatchlistStore((s) => s.rows);
  const symbols = useWatchlistStore((s) => s.symbols);
  const sort = useWatchlistStore((s) => s.sort);
  const search = useWatchlistStore((s) => s.search);
  const frozenOrder = useWatchlistStore((s) => s.frozenOrder);
  const highlightId = useWatchlistStore((s) => s.highlightId);
  const oiWindowMin = useWatchlistStore((s) => s.oiWindowMin);
  const setSort = useWatchlistStore((s) => s.setSort);
  const setSearch = useWatchlistStore((s) => s.setSearch);
  const clock = useNow(1000, now);

  const visible = useMemo(() => selectVisibleRows({ rows, sort, search, symbols, marketFilter, frozenOrder }), [rows, sort, search, symbols, marketFilter, frozenOrder]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: visible.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  // Keep the marked row in view while stepping with the arrow keys, wherever the focus is.
  const markedId = highlightId ?? selectedId;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    const index = visibleRef.current.findIndex((row) => row.id === markedId);
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'auto' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markedId]);

  const columns: { key: SortKey; label: string; className: string }[] = [
    { key: 'symbol', label: 'Symbol', className: 'col-symbol' },
    { key: 'price', label: 'Price', className: 'col-num' },
    { key: 'chgPct', label: '24h %', className: 'col-num' },
    { key: 'volUsd', label: 'Vol (USD)', className: 'col-num' },
    { key: 'fundingRate', label: 'FR %', className: 'col-fr' },
    { key: 'oiUsd', label: 'OI (USD)', className: 'col-num' },
    { key: 'oiChgPct', label: `OI chg % (${oiWindowMin}m)`, className: 'col-num' },
  ];

  const renderRow = (row: WatchRow, top: number) => {
    const info = symbols[row.id];
    const selected = row.id === markedId;
    return (
      <div
        key={row.id}
        role="row"
        aria-selected={selected}
        className={`wl-row${selected ? ' selected' : ''}`}
        style={{ transform: `translateY(${top}px)`, height: ROW_HEIGHT }}
        onClick={(e) => (e.ctrlKey || e.metaKey ? onOpenTab?.(row.id) : onSelect(row.id))}
        onAuxClick={(e) => {
          if (e.button === 1) onOpenTab?.(row.id);
        }}
        onMouseDown={(e) => {
          // Stops the browser's middle-button auto-scroll, so the middle click can open a tab.
          if (e.button === 1) e.preventDefault();
        }}
      >
        <div role="cell" className="col-symbol">{toBinanceSymbol(row.id)}</div>
        <div role="cell" className="col-num">{formatPrice(row.price, info?.priceDecimals ?? 2)}</div>
        <div role="cell" className={`col-num ${tone(row.chgPct)}`}>{formatPct(row.chgPct)}</div>
        <div role="cell" className="col-num">{formatCompact(row.volUsd)}</div>
        <div role="cell" className="col-fr">
          {row.fundingRate == null ? (
            formatPct(null)
          ) : (
            <>
              <span className={tone(row.fundingRate)}>{formatPct(row.fundingRate, 4)}</span>
              <span className="muted"> {info?.fundingIntervalHours ?? 8}h </span>
              <span className="muted">{row.nextFundingTime == null ? '' : formatCountdown(row.nextFundingTime - clock)}</span>
            </>
          )}
        </div>
        <div role="cell" className="col-num">{formatCompact(row.oiUsd)}</div>
        <div role="cell" className={`col-num ${tone(row.oiChgPct)}`}>{formatPct(row.oiChgPct)}</div>
      </div>
    );
  };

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
        <input
          type="search"
          role="searchbox"
          aria-label="Search symbols"
          placeholder="Search symbol"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </header>
      <div role="table" aria-label="Futures watchlist" className="wl-table">
        <div role="row" className="wl-head">
          {columns.map((col) => (
            <div
              key={col.key}
              role="columnheader"
              tabIndex={0}
              aria-sort={sort.key === col.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
              className={`${col.className}${sort.key === col.key ? ' sorted' : ''}`}
              onClick={() => setSort(col.key)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSort(col.key);
                }
              }}
            >
              {col.label}
              <span className="sort-arrow" aria-hidden="true">{sort.key === col.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
            </div>
          ))}
        </div>
        <div ref={scrollRef} className="wl-scroll">
          {visible.length === 0 ? (
            <p className="wl-empty">{search.trim() ? `No symbols match "${search.trim()}".` : 'Waiting for market data…'}</p>
          ) : (
            <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
              {virtualizer.getVirtualItems().map((item) => renderRow(visible[item.index]!, item.start))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
