import { checklistNeeds, evaluateChecklist, toBinanceSymbol, type CheckData, type EvaluatedRow, type Lean } from '@scalphelper/shared';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { apiTimed } from '../lib/api';
import { createChecklistData, type ChecklistFeed } from '../lib/checklistData';
import { checklistRows, tabsStore, type TabsState } from '../stores/tabsStore';
import { selectVisibleRows, useWatchlistStore } from '../stores/watchlistStore';
import { ChecklistSettings } from './ChecklistSettings';

interface Props {
  store?: StoreApi<TabsState>;
  /** Injected by tests. */
  createData?: typeof createChecklistData;
}

const FOOTER = 'Evidence only, not a signal. Closed bars only.';
const EMPTY_FEED: ChecklistFeed = { symbolId: null, stale: false, candles: {}, oi: {}, reasons: {}, ratios: {}, fundingHist: null };
const LEAN_WORDS: Record<Lean['lean'], string> = { long: 'LONG', short: 'SHORT', mixed: 'MIXED', none: 'not enough data' };

/** ▲ leans long, ▼ short, – neutral, ◆ a condition; no icon when the data is missing. */
function icon(row: EvaluatedRow): { glyph: string; className: string } | null {
  if (row.result.lean === 'na') return null;
  if (row.role === 'condition') return { glyph: '◆', className: 'check-cond' };
  if (row.result.lean === 'long') return { glyph: '▲', className: 'check-up' };
  if (row.result.lean === 'short') return { glyph: '▼', className: 'check-down' };
  return { glyph: '–', className: 'check-neutral' };
}

/**
 * The coin's rank by 24h USD volume within the market filter, as 'position/of'; '' when it is not
 * there. The selector runs on every render, so the sort is kept until the rows or the coin change:
 * a coin switch re-renders the panel without sorting the watchlist again.
 */
function useRank(symbolId: string | null, marketFilter: TabsState['file']['settings']['marketFilter']): CheckData['rank'] {
  const cache = useRef<{ rows: unknown; symbols: unknown; symbolId: string | null; marketFilter: unknown; key: string } | null>(null);
  const key = useWatchlistStore((state) => {
    const last = cache.current;
    if (last && last.rows === state.rows && last.symbols === state.symbols && last.symbolId === symbolId && last.marketFilter === marketFilter) return last.key;
    let key = '';
    if (symbolId) {
      const rows = selectVisibleRows({ rows: state.rows, symbols: state.symbols, sort: { key: 'volUsd', dir: 'desc' }, search: '', marketFilter });
      const index = rows.findIndex((r) => r.id === symbolId);
      key = index === -1 ? '' : `${index + 1}/${rows.length}`;
    }
    cache.current = { rows: state.rows, symbols: state.symbols, symbolId, marketFilter, key };
    return key;
  });
  return useMemo(() => {
    if (!key) return null;
    const [position, of] = key.split('/').map(Number);
    return { position: position!, of: of! };
  }, [key]);
}

/**
 * The scalp checklist for the active tab's coin: evidence row by row, and which way the votes
 * lean. Candles and OI come from checklistData; funding and volume live from the watchlist.
 */
export function ChecklistPanel({ store = tabsStore, createData = createChecklistData }: Props) {
  const activeId = useStore(store, (s) => s.activeTab().symbolId);
  const settings = useStore(store, (s) => s.file.settings);
  const setChecklist = useStore(store, (s) => s.setChecklist);
  const rows = useMemo(() => checklistRows(settings), [settings]);
  const needs = useMemo(() => checklistNeeds(rows), [rows]);
  const [feed, setFeed] = useState<ChecklistFeed>(EMPTY_FEED);
  const [editing, setEditing] = useState(false);

  const data = useRef<ReturnType<typeof createChecklistData> | null>(null);
  useEffect(() => {
    const created = createData(
      { fetch: apiTimed, now: () => Date.now(), setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: (t) => window.clearTimeout(t as number) },
      setFeed,
    );
    data.current = created;
    return () => {
      created.dispose();
      data.current = null;
    };
  }, [createData]);
  useEffect(() => {
    data.current?.show(activeId, needs);
  }, [activeId, needs, createData]);

  // The rows belong to the coin of the feed: while a new coin loads, the previous one stays, dimmed.
  const shownId = feed.symbolId ?? activeId;
  const symbolsLoaded = useWatchlistStore((s) => Object.keys(s.symbols).length > 0);
  const activeListed = useWatchlistStore((s) => activeId in s.symbols);
  const row = useWatchlistStore((s) => s.rows[shownId] ?? null);
  const symbol = useWatchlistStore((s) => s.symbols[shownId] ?? null);
  const rank = useRank(shownId, settings.marketFilter);

  // On a coin switch the feed only turns stale, with the same data: nothing is evaluated again.
  const { candles, oi, reasons, ratios, fundingHist } = feed;
  const evaluated = useMemo(
    () => evaluateChecklist(rows, { candles, oi, row, symbol, rank, reasons, ratios, fundingHist, depth: null }),
    [rows, candles, oi, reasons, ratios, fundingHist, row, symbol, rank],
  );

  const unlisted = symbolsLoaded && !activeListed;
  const name = toBinanceSymbol(unlisted ? activeId : shownId);
  const { lean } = evaluated;

  return (
    <section className="checklist" aria-label="Scalp checklist">
      <header className="checklist-header">
        <h2>{name}</h2>
        {!unlisted && (
          <>
            <span className={`checklist-lean lean-${lean.lean}`}>Lean: {LEAN_WORDS[lean.lean]}</span>
            <span className="checklist-votes muted">
              {lean.long} long · {lean.short} short · {lean.neutral} neutral
            </span>
            {feed.stale && shownId !== activeId && <span className="muted">loading {toBinanceSymbol(activeId)}…</span>}
          </>
        )}
        <span className="spacer" />
        <button type="button" className="icon-button" aria-label="Checklist settings" title="Checklist settings" onClick={() => setEditing(true)}>
          ⚙
        </button>
      </header>
      {unlisted ? (
        <p className="checklist-empty muted">no data</p>
      ) : (
        <ul className={feed.stale ? 'checklist-rows checklist-stale' : 'checklist-rows'}>
          {evaluated.rows.map((r) => {
            if (r.unavailable) {
              return (
                <li key={r.id} className="checklist-row unavailable">
                  <span className="checklist-label muted">{r.defId} · unavailable</span>
                </li>
              );
            }
            const mark = icon(r);
            return (
              <li key={r.id} className="checklist-row">
                <span className={`checklist-icon ${mark?.className ?? ''}`} aria-hidden={mark ? undefined : true}>
                  {mark?.glyph ?? ''}
                </span>
                <span className="checklist-label">{r.label}</span>
                <span className={r.result.lean === 'na' ? 'checklist-text muted' : 'checklist-text'}>{r.result.text}</span>
              </li>
            );
          })}
        </ul>
      )}
      <footer className="checklist-footer muted">{FOOTER}</footer>
      {editing && (
        <ChecklistSettings
          rows={rows}
          onApply={(next) => setChecklist(next)}
          onReset={() => setChecklist(null)}
          onClose={() => setEditing(false)}
        />
      )}
    </section>
  );
}
