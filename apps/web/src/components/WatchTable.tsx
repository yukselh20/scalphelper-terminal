import { formatCompact, formatCountdown, formatPct, formatPrice, toBinanceSymbol } from '@scalphelper/shared';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useRef } from 'react';
import type { SortDir, SortKey } from '../lib/sortRows';
import { useNow } from '../lib/useNow';
import { useWatchlistStore, type ListItem } from '../stores/watchlistStore';

interface Props {
  ariaLabel: string;
  items: ListItem[];
  /** The row with the highlight: the active coin, or the one an arrow key is held on. */
  markedId: string;
  /** Null: no column is sorted (a user list in its pasted order). */
  sort: { key: SortKey; dir: SortDir } | null;
  onSort(key: SortKey): void;
  /** Click: load the coin into the active tab. */
  onSelect(id: string): void;
  /** Ctrl+click or middle-click: open the coin in a tab of its own. */
  onOpenTab(id: string): void;
  /** When set, each row has a remove button and Delete removes the marked row. */
  onRemove?: (id: string) => void;
  emptyText: string;
  now?: () => number;
}

const ROW_HEIGHT = 28;
const tone = (value: number | null) => (value == null || value === 0 ? '' : value > 0 ? 'up' : 'down');

/** The watchlist's table: sortable header, virtual rows, the marked row kept in view. */
export function WatchTable({ ariaLabel, items, markedId, sort, onSort, onSelect, onOpenTab, onRemove, emptyText, now = Date.now }: Props) {
  const symbols = useWatchlistStore((s) => s.symbols);
  const oiWindowMin = useWatchlistStore((s) => s.oiWindowMin);
  const clock = useNow(1000, now);
  const scrollRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 12,
  });

  // Keep the marked row in view while stepping with the arrow keys, wherever the focus is.
  const itemsRef = useRef(items);
  itemsRef.current = items;
  useEffect(() => {
    const index = itemsRef.current.findIndex((item) => item.id === markedId);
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

  const renderRow = ({ id, row, listed }: ListItem, top: number) => {
    const info = symbols[id];
    const selected = id === markedId;
    const v = listed ? row : null;
    return (
      <div
        key={id}
        role="row"
        aria-selected={selected}
        aria-disabled={listed ? undefined : true}
        title={listed ? undefined : 'Binance no longer lists this symbol'}
        className={`wl-row${selected ? ' selected' : ''}${listed ? '' : ' unlisted'}`}
        style={{ transform: `translateY(${top}px)`, height: ROW_HEIGHT }}
        onClick={(e) => {
          if (!listed) return;
          if (e.ctrlKey || e.metaKey) onOpenTab(id);
          else onSelect(id);
        }}
        onAuxClick={(e) => {
          if (listed && e.button === 1) onOpenTab(id);
        }}
        onMouseDown={(e) => {
          // Stops the browser's middle-button auto-scroll, so the middle click can open a tab.
          if (e.button === 1) e.preventDefault();
        }}
      >
        <div role="cell" className="col-symbol">{toBinanceSymbol(id)}</div>
        <div role="cell" className="col-num">{formatPrice(v?.price ?? null, info?.priceDecimals ?? 2)}</div>
        <div role="cell" className={`col-num ${tone(v?.chgPct ?? null)}`}>{formatPct(v?.chgPct ?? null)}</div>
        <div role="cell" className="col-num">{formatCompact(v?.volUsd ?? null)}</div>
        <div role="cell" className="col-fr">
          {v?.fundingRate == null ? (
            formatPct(null)
          ) : (
            <>
              <span className={tone(v.fundingRate)}>{formatPct(v.fundingRate, 4)}</span>
              <span className="muted"> {info?.fundingIntervalHours ?? 8}h </span>
              <span className="muted">{v.nextFundingTime == null ? '' : formatCountdown(v.nextFundingTime - clock)}</span>
            </>
          )}
        </div>
        <div role="cell" className="col-num">{formatCompact(v?.oiUsd ?? null)}</div>
        <div role="cell" className={`col-num ${tone(v?.oiChgPct ?? null)}`}>{formatPct(v?.oiChgPct ?? null)}</div>
        {onRemove && (
          <div role="cell" className="col-remove">
            <button
              type="button"
              className="wl-remove"
              aria-label={`Remove ${toBinanceSymbol(id)}`}
              title="Remove from the list"
              onClick={(e) => {
                e.stopPropagation();
                onRemove(id);
              }}
            >
              ✕
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      role="table"
      aria-label={ariaLabel}
      className={`wl-table${onRemove ? ' removable' : ''}`}
      onKeyDown={(e) => {
        if (e.key !== 'Delete' || !onRemove) return;
        if (!items.some((item) => item.id === markedId)) return;
        e.preventDefault();
        onRemove(markedId);
      }}
    >
      <div role="row" className="wl-head">
        {columns.map((col) => (
          <div
            key={col.key}
            role="columnheader"
            tabIndex={0}
            aria-sort={sort?.key === col.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
            className={`${col.className}${sort?.key === col.key ? ' sorted' : ''}`}
            onClick={() => onSort(col.key)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onSort(col.key);
              }
            }}
          >
            {col.label}
            <span className="sort-arrow" aria-hidden="true">{sort?.key === col.key ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</span>
          </div>
        ))}
        {onRemove && <div role="columnheader" className="col-remove" aria-label="Remove" />}
      </div>
      <div ref={scrollRef} className="wl-scroll">
        {items.length === 0 ? (
          <p className="wl-empty">{emptyText}</p>
        ) : (
          <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
            {virtualizer.getVirtualItems().map((item) => renderRow(items[item.index]!, item.start))}
          </div>
        )}
      </div>
    </div>
  );
}
