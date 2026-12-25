import {
  dirOf,
  formatPrice,
  isOpen,
  JOURNAL,
  journalStats,
  lastStop,
  movesInForce,
  toBinanceSymbol,
  TRADE_HORIZONS,
  type GroupStats,
  type JournalStats,
  type TradeMode,
  type TradeView,
} from '@scalphelper/shared';
import { useMemo, useState, type ReactNode } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { canVoid, contextLines, dayClock, isRunning, restText, signedPct, signedR, stageText, statusText, tone, verdictText } from '../lib/journalText';
import { useNow } from '../lib/useNow';
import type { JournalState } from '../stores/journalStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { ConfirmDialog, PromptDialog } from './Dialogs';

export interface JournalActions {
  close(id: string): Promise<unknown>;
  voidTrade(id: string, reason: string): Promise<unknown>;
  moveStop(id: string, stop: number): Promise<unknown>;
  /** Loads the coin in the active tab. */
  open(symbol: string): void;
  /** Opens the log form for the active tab's coin. */
  logTrade(): void;
}

type Asking = { kind: 'close' | 'void'; trade: TradeView };

/** The trade journal: what was logged and what it made. It never places an order. */
export function JournalPanel({ store, actions }: { store: StoreApi<JournalState>; actions: JournalActions }) {
  const { trades, notices, loaded, problem, clockOffset } = useStore(store);
  const [tab, setTab] = useState<'trades' | 'stats'>('trades');
  return (
    <div className="journal-panel">
      <div className="journal-header" role="tablist" aria-label="Journal">
        {(['trades', 'stats'] as const).map((id) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} className={`menu-button${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
            {id === 'trades' ? 'Trades' : 'Stats'}
          </button>
        ))}
        <span className="spacer" />
        <button type="button" className="menu-button" onClick={actions.logTrade}>
          Log trade
        </button>
      </div>
      {[...notices, ...(problem ? [`The journal could not be read: ${problem}`] : [])].map((text) => (
        <p key={text} className="journal-note" role="status">
          {text}
        </p>
      ))}
      {tab === 'trades' ? <Trades trades={trades} clockOffset={clockOffset} loaded={loaded} actions={actions} /> : <Stats trades={trades} />}
    </div>
  );
}

function Trades({ trades, clockOffset, loaded, actions }: { trades: TradeView[]; clockOffset: number; loaded: boolean; actions: JournalActions }) {
  const now = useNow(1000) + clockOffset;
  const [shown, setShown] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      setAsking(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  const ask = (next: Asking | null) => {
    setError(null);
    setAsking(next);
  };

  if (trades.length === 0) return <p className="muted">{loaded ? 'No trade logged yet. Right-click a chart at your stop price, or press Log trade.' : 'Loading…'}</p>;
  const ordered = [...trades.filter(isOpen), ...trades.filter((t) => !isOpen(t))];
  return (
    <>
      {error && !(asking?.kind === 'void') && (
        <p className="journal-note" role="alert">
          {error}
        </p>
      )}
      <ul className="journal-trades">
        {ordered.map((trade) => (
          <TradeRow
            key={trade.id}
            trade={trade}
            now={now}
            open={shown === trade.id}
            onToggle={() => setShown((id) => (id === trade.id ? null : trade.id))}
            onClose={() => ask({ kind: 'close', trade })}
            onVoid={() => ask({ kind: 'void', trade })}
            onCoin={() => actions.open(trade.symbol)}
            onStop={(stop) => void run(() => (stop > 0 ? actions.moveStop(trade.id, stop) : Promise.reject(new Error('The stop must be a price above zero'))))}
          />
        ))}
      </ul>
      {asking?.kind === 'close' && (
        <ConfirmDialog
          title={`Close ${toBinanceSymbol(asking.trade.symbol)} ${asking.trade.side}?`}
          body="The journal entry is closed at the live price. No order is placed: close a real position at the exchange yourself."
          confirmLabel="Close trade"
          onConfirm={() => {
            const { id } = asking.trade;
            setAsking(null);
            void run(() => actions.close(id));
          }}
          onClose={() => ask(null)}
        />
      )}
      {asking?.kind === 'void' && (
        <PromptDialog title={`Void ${toBinanceSymbol(asking.trade.symbol)}: why?`} label="Reason" error={error} onSubmit={(reason) => void run(() => actions.voidTrade(asking.trade.id, reason))} onClose={() => ask(null)} />
      )}
    </>
  );
}

function TradeRow({ trade, now, open, onToggle, onClose, onVoid, onCoin, onStop }: { trade: TradeView; now: number; open: boolean; onToggle(): void; onClose(): void; onVoid(): void; onCoin(): void; onStop(stop: number): void }) {
  const decimals = useWatchlistStore((s) => s.symbols[trade.symbol]?.priceDecimals ?? 4);
  const running = trade.exit === null && trade.closeAskedAt === null && trade.voidAskedAt === null;
  const moves = movesInForce(trade).length;
  const live = useWatchlistStore((s) => (running ? (s.rows[trade.symbol]?.price ?? null) : null));
  const coin = toBinanceSymbol(trade.symbol);
  // What closing now would make, before funding.
  const now0 = live === null ? null : dirOf(trade.side) * (live / trade.entry - 1) * 100 - JOURNAL.costPct;
  const net = trade.result?.netPct ?? now0;
  const r = trade.result?.r ?? (now0 === null ? null : now0 / trade.stopPct);
  const active = isRunning(trade);
  return (
    <li className={`journal-trade${trade.void ? ' void' : ''}`} data-trade={trade.id}>
      <div className="journal-line">
        <span className="muted">{dayClock(trade.t)}</span>
        <button type="button" className="coin-link" onClick={onCoin}>
          {coin}
        </button>
        <span className={trade.side === 'long' ? 'up' : 'down'}>{trade.side}</span>
        <span className={`journal-mode ${trade.mode}`}>{trade.mode}</span>
        <span>
          {formatPrice(trade.entry, decimals)} → {formatPrice(trade.exit?.price ?? live, decimals)}
        </span>
        <span className={tone(net)}>
          {signedPct(net)} · {signedR(r)}
        </span>
        <span className="muted">{statusText(trade)}</span>
        {moves > 0 && <span className="muted">stop moved {moves}x</span>}
        <span className="spacer" />
        {active && <StopField key={lastStop(trade)} coin={coin} stop={lastStop(trade).toFixed(decimals)} onStop={onStop} />}
        {active && canVoid(trade, now, JOURNAL.voidWindowMs) && (
          <button type="button" className="link-button" onClick={onVoid}>
            Void
          </button>
        )}
        {active && (
          <button type="button" className="menu-button" aria-label={`Close ${coin}`} onClick={onClose}>
            Close
          </button>
        )}
        <button type="button" className="icon-button" aria-label={`${open ? 'Hide' : 'Show'} details of ${coin}`} aria-expanded={open} onClick={onToggle}>
          {open ? '▾' : '▸'}
        </button>
      </div>
      {open && <TradeDetails trade={trade} decimals={decimals} />}
    </li>
  );
}

/** The stop of an open trade. Enter moves it; the server takes only a tighter one. */
function StopField({ coin, stop, onStop }: { coin: string; stop: string; onStop(stop: number): void }) {
  const [value, setValue] = useState(stop);
  const changed = value.trim() !== '' && Number(value) !== Number(stop);
  return (
    <form
      className="journal-stop"
      title="Only tighter. It holds from the next minute's candle. No order is placed: move a real stop at the exchange yourself."
      onSubmit={(e) => {
        e.preventDefault();
        if (changed) onStop(Number(value));
      }}
    >
      <label>
        Stop <input type="text" inputMode="decimal" aria-label={`Stop of ${coin}`} value={value} onChange={(e) => setValue(e.target.value)} />
      </label>
      <button type="submit" className="menu-button" disabled={!changed}>
        Move
      </button>
    </form>
  );
}

function TradeDetails({ trade, decimals }: { trade: TradeView; decimals: number }) {
  const held = movesInForce(trade);
  const lines: [string, ReactNode][] = [
    ['Stop', `${formatPrice(trade.stop, decimals)} (${trade.stopPct.toFixed(2)} % away)${trade.stopMoves.length > 0 ? ' · the original one, which R is measured by' : ''}`],
    ...trade.stopMoves.map(
      (move) => ['Stop moved', `${dayClock(move.t)} · ${formatPrice(move.from, decimals)} → ${formatPrice(move.to, decimals)}${held.includes(move) ? '' : ' · never in force: the trade ended first'}`] as [string, string],
    ),
    ['Target', trade.target === null ? 'none' : formatPrice(trade.target, decimals)],
    ['Reason', `${trade.tags.join(', ')}${trade.note ? ` · ${trade.note}` : ''}`],
    ['Confidence', `${trade.confidence} of 3`],
    ...(trade.waiting ? [['Pending', trade.waiting] as [string, string]] : []),
    ...(trade.void ? [['Void', trade.void.reason] as [string, string]] : []),
    ...(trade.voidAskedAt !== null && !trade.void ? [['Void', trade.exit ? 'refused: the trade had ended before the click' : 'asked, being checked against the data up to the click'] as [string, string]] : []),
    ...(trade.exit
      ? ([
          ['Closed', `${dayClock(trade.exit.t)}${trade.exit.partial ? ' · a minute could not be checked any more: a touched stop is assumed' : ''}`],
          ['Best / worst', `${signedPct(trade.exit.bestPct)} / ${signedPct(trade.exit.worstPct)}`],
        ] as [string, string][])
      : []),
    ...(trade.result
      ? ([
          ['Funding paid', signedPct(trade.result.fundingPct, 4)],
          ['BTC, same window', `${signedPct(trade.result.btcPct)} for a ${trade.side}`],
        ] as [string, string][])
      : []),
    ['Net at 1h / 4h / 24h', TRADE_HORIZONS.map(({ id }) => signedPct(trade.horizons[id]?.netPct)).join(' / ')],
  ];
  return (
    <div className="journal-details">
      <Lines lines={lines} />
      <h4>At the entry</h4>
      <Lines lines={contextLines(trade)} />
      {trade.context?.checklist && (
        <details>
          <summary>Checklist rows</summary>
          <Lines lines={trade.context.checklist.rows.map((row) => [row.label, row.text])} />
        </details>
      )}
    </div>
  );
}

const Lines = ({ lines }: { lines: [string, ReactNode][] }) => (
  <dl>
    {lines.map(([label, text], i) => (
      <div key={`${label}${i}`}>
        <dt>{label}</dt>
        <dd>{text}</dd>
      </div>
    ))}
  </dl>
);

function Stats({ trades }: { trades: TradeView[] }) {
  const real = useMemo(() => journalStats(trades, 'real'), [trades]);
  const paper = useMemo(() => journalStats(trades, 'paper'), [trades]);
  return (
    <>
      <ModeStats mode="real" stats={real} />
      <ModeStats mode="paper" stats={paper} />
      <p className="muted">
        Net after {JOURNAL.costPct} % costs and funding. Net − BTC takes off what BTC did over each trade&apos;s own window, in the trade&apos;s direction. Day mean: each day&apos;s trades averaged first.
      </p>
    </>
  );
}

function ModeStats({ mode, stats }: { mode: TradeMode; stats: JournalStats }) {
  const { all, verdict } = stats;
  const rest = restText(stats);
  const splits: { key: string; name: string; stats: GroupStats }[] = [
    ...stats.bySide.map((g) => ({ key: `s${g.key}`, name: g.key === 'long' ? 'Long' : 'Short', stats: g.stats })),
    ...stats.byConfidence.map((g) => ({ key: `c${g.key}`, name: `Confidence ${g.key}`, stats: g.stats })),
    ...stats.byTag.map((g) => ({ key: `t${g.key}`, name: g.key, stats: g.stats })),
    ...stats.byStopMove.map((g) => ({ key: `m${g.key}`, name: g.key === 'moved' ? 'Stop moved' : 'Stop not moved', stats: g.stats })),
  ].filter((g) => g.stats.n > 0);
  return (
    <section aria-label={mode === 'real' ? 'Real trades' : 'Paper trades'}>
      <h3>{mode === 'real' ? 'Real' : 'Paper'}</h3>
      <p className={verdict === 'winning' ? 'up' : verdict === 'losing' ? 'down' : ''}>
        <strong>{verdictText(verdict) ?? stageText(all)}</strong>
      </p>
      {rest && <p className="muted">{rest}</p>}
      {all.stage !== 'tooFew' && <StatsTable rows={[{ key: 'all', name: 'All', stats: all }]} />}
      {all.stage !== 'tooFew' && splits.length > 0 && (
        <>
          <h4>By side, confidence, tag and stop moved: information only</h4>
          <StatsTable rows={splits} />
        </>
      )}
    </section>
  );
}

const Value = ({ value }: { value: number | null }) => <td className={tone(value)}>{signedPct(value)}</td>;

function StatsTable({ rows }: { rows: { key: string; name: string; stats: GroupStats }[] }) {
  return (
    <div className="journal-table">
      <table>
        <thead>
          <tr>
            {['', 'Trades', 'Days', 'Win', 'Mean R', 'Net', 'Net − BTC', 'Day mean [95 %]', '1h', '4h', '24h'].map((name) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, name, stats: s }) => (
            <tr key={key}>
              <th scope="row">{name}</th>
              <td>{s.n}</td>
              <td>{s.days}</td>
              {s.stage === 'tooFew' ? (
                <td colSpan={8} className="muted">
                  too few to judge
                </td>
              ) : (
                <>
                  <td>{Math.round(s.winRate * 100)} %</td>
                  <td className={tone(s.meanR)}>{signedR(s.meanR)}</td>
                  <Value value={s.meanNet} />
                  <Value value={s.meanNetMinusBtc} />
                  <td>
                    {signedPct(s.dayMean)} [{signedPct(s.ci95[0])}, {signedPct(s.ci95[1])}]
                  </td>
                  {TRADE_HORIZONS.map(({ id }) => (
                    <Value key={id} value={s.horizons[id]} />
                  ))}
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
