import { activeTab, alertsExport, toBinanceSymbol, type AlertCondition, type AlertEntry, type AlertRule } from '@scalphelper/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore, type StoreApi } from 'zustand';
import type { ImportReply } from '../lib/api';
import { alertsExportFileName, clockText, ruleSummary, scopeText, setupSummary } from '../lib/alertText';
import { downloadText } from '../lib/exportImport';
import { buildCoinPath } from '../lib/route';
import type { AlertsState } from '../stores/alertsStore';
import type { TabsState } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { AlertForm, type AlertFormActions } from './AlertForm';
import { ConfirmDialog } from './Dialogs';

export interface AlertsActions extends AlertFormActions {
  deleteAlert(id: string): Promise<unknown>;
  importAlerts(file: unknown): Promise<ImportReply>;
  /** Loads the coin in the active tab, as a watchlist click does. */
  open(symbol: string): void;
  /** Opens the journal's log form; from a history entry with that alert's `seq`. */
  logTrade?(symbol: string, alertSeq?: number): void;
}

const PAGE = 100;
/** The alerts store keeps this many entries; older pages would fall off it again. */
const KEPT = 500;
const SHORTLIST_POLL_MS = 5000;

/** A coin named in the panel: a click loads it in the active tab, as a watchlist click does. */
function CoinLink({ symbol, className, onOpen }: { symbol: string; className?: string; onOpen(symbol: string): void }) {
  return (
    <button type="button" className={`coin-link${className ? ` ${className}` : ''}`} onClick={() => onOpen(symbol)}>
      {toBinanceSymbol(symbol)}
    </button>
  );
}

const mark = (held: boolean | null) => (held === true ? '✓' : held === false ? '✗' : '–');

/** '4 added, 2 replaced, 1 refused: unknown list 'x''. */
export function importResultText(reply: ImportReply): string {
  const text = `${reply.added.length} added, ${reply.replaced.length} replaced, ${reply.refused.length} refused`;
  return reply.refused.length > 0 ? `${text}: ${reply.refused.map((r) => (r.id ? `${r.id}: ${r.error}` : r.error)).join('; ')}` : text;
}

type Editing = { kind: 'new' } | { kind: 'edit'; rule: AlertRule } | { kind: 'delete'; rule: AlertRule };

/** The rules (switch, edit, delete), the setup short lists, export and import, and the history. */
export function AlertsPanel({ store, tabs, actions }: { store: StoreApi<AlertsState>; tabs: StoreApi<TabsState>; actions: AlertsActions }) {
  const rules = useStore(store, (s) => s.rules);
  const status = useStore(store, (s) => s.status);
  const missed = useStore(store, (s) => s.missed);
  const missedSeqs = useStore(store, (s) => s.missedSeqs);
  const unlocked = useStore(store, (s) => s.soundUnlocked);
  const muted = useStore(store, (s) => s.muted);
  const permission = useStore(store, (s) => s.permission);
  const lists = useStore(tabs, (s) => s.file.lists);
  const symbols = useWatchlistStore((s) => s.symbols);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // The short list is read again only while one is open: collapsed, the panel reads nothing.
  const anyExpanded = expanded.length > 0;
  useEffect(() => {
    if (!anyExpanded) return;
    const timer = setInterval(() => void store.getState().refresh().catch(() => {}), SHORTLIST_POLL_MS);
    return () => clearInterval(timer);
  }, [anyExpanded, store]);

  const changed = () => void store.getState().refresh().catch(() => {});
  const run = async (fn: () => Promise<unknown>) => {
    setNote(null);
    try {
      await fn();
      changed();
    } catch (err) {
      setNote(err instanceof Error ? err.message : String(err));
    }
  };

  const toggle = (rule: AlertRule) =>
    run(async () => {
      if (!rule.enabled) await actions.askPermission().catch(() => {});
      await actions.updateAlert(rule.id, { ...rule, enabled: !rule.enabled });
    });

  const exportRules = () => downloadText(alertsExportFileName(new Date()), JSON.stringify(alertsExport(store.getState().rules), null, 2));

  const importRules = async (picked: File | undefined) => {
    if (!picked) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await picked.text());
    } catch {
      setNote(`${picked.name} is not a JSON file; nothing was imported`);
      return;
    }
    await run(async () => setNote(importResultText(await actions.importAlerts(parsed))));
  };

  return (
    <div className="alerts-panel">
      <div className="alerts-header">
        {missed > 0 && (
          <>
            <span className="alert-missed">🔔 {missed} missed</span>
            <button type="button" className="menu-button" onClick={() => void store.getState().ack(Math.max(...missedSeqs)).catch(() => {})}>
              Mark seen
            </button>
          </>
        )}
        {muted ? <span className="muted">sound muted</span> : !unlocked && <span className="muted">sound off</span>}
        {permission === 'denied' && <span className="alerts-blocked">browser notifications blocked</span>}
        <span className="spacer" />
        {actions.logTrade && (
          <button type="button" className="menu-button" onClick={() => actions.logTrade!(activeTab(tabs.getState().workspace).symbolId)}>
            Log trade
          </button>
        )}
        <button type="button" className="menu-button" onClick={exportRules}>
          ⤓ Export
        </button>
        <button type="button" className="menu-button" onClick={() => fileInputRef.current?.click()}>
          ⤒ Import
        </button>
        <button type="button" className="menu-button" onClick={() => setEditing({ kind: 'new' })}>
          + New
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          aria-label="Import alerts file"
          hidden
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = '';
            void importRules(picked);
          }}
        />
      </div>
      {note && (
        <p className="alerts-note" role="status">
          {note}
        </p>
      )}

      <h3 className="alerts-heading">Rules</h3>
      <div className="alert-rules">
        {rules.map((rule) => {
          const ruleStatus = status.find((s) => s.ruleId === rule.id);
          const fired = !rule.enabled && rule.firedAt !== undefined;
          const open = expanded.includes(rule.id);
          const shortlist = ruleStatus?.shortlist ?? [];
          return (
            <div key={rule.id} data-rule={rule.id} className={`alert-rule${rule.enabled ? '' : ' off'}${fired ? ' fired' : ''}`}>
              <div className="alert-rule-line">
                <input type="checkbox" aria-label={rule.enabled ? `Switch ${rule.name} off` : `Switch ${rule.name} on`} checked={rule.enabled} onChange={() => void toggle(rule)} />
                <span className="alert-rule-name">{rule.name}</span>
                {rule.scope.kind === 'coin' ? (
                  <CoinLink symbol={rule.scope.symbol} className="alert-rule-scope" onOpen={actions.open} />
                ) : (
                  <span className="alert-rule-scope">{scopeText(rule.scope, lists)}</span>
                )}
                <span className="alert-rule-summary">{ruleSummary(rule, symbols)}</span>
                {fired && <span className="alert-rule-fired">fired {clockText(rule.firedAt!)}</span>}
                {ruleStatus?.note && <span className="alert-rule-note">{ruleStatus.note}</span>}
                <span className="spacer" />
                {rule.kind === 'setup' && (
                  <button type="button" className="link-button" aria-expanded={open} onClick={() => setExpanded((ids) => (open ? ids.filter((id) => id !== rule.id) : [...ids, rule.id]))}>
                    short list {shortlist.length} {open ? '▾' : '▸'}
                  </button>
                )}
                <button type="button" className="icon-button" aria-label={`Edit ${rule.name}`} onClick={() => setEditing({ kind: 'edit', rule })}>
                  ✎
                </button>
                {rule.kind !== 'setup' && (
                  <button type="button" className="icon-button" aria-label={`Delete ${rule.name}`} onClick={() => setEditing({ kind: 'delete', rule })}>
                    🗑
                  </button>
                )}
              </div>
              {open && (
                <ul className="alert-shortlist">
                  {shortlist.length === 0 && <li className="muted">No coin passes the first three conditions now.</li>}
                  {shortlist.map((coin) => (
                    <li key={coin.symbol}>
                      <CoinLink symbol={coin.symbol} className="alert-shortlist-coin" onOpen={actions.open} />
                      <ul>
                        {coin.conditions.map((c) => (
                          <li key={c.label} className={c.held === true ? 'held' : c.held === false ? 'not-held' : 'na'}>
                            <span className="alert-mark">{mark(c.held)}</span> <span>{c.label}</span> <span className="muted">{c.text}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <h3 className="alerts-heading">History</h3>
      <AlertHistory store={store} missedSeqs={missedSeqs} onOpen={actions.open} onLogTrade={actions.logTrade} />

      {(editing?.kind === 'new' || editing?.kind === 'edit') && (
        <AlertForm
          rule={editing.kind === 'edit' ? editing.rule : undefined}
          tabs={tabs}
          actions={{
            askPermission: actions.askPermission,
            createAlert: async (rule) => {
              const saved = await actions.createAlert(rule);
              changed();
              return saved;
            },
            updateAlert: async (id, rule) => {
              const saved = await actions.updateAlert(id, rule);
              changed();
              return saved;
            },
          }}
          onClose={() => setEditing(null)}
        />
      )}
      {editing?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete ${editing.rule.name}?`}
          body={`${editing.rule.name} on ${scopeText(editing.rule.scope, lists)} is removed. Its history entries are kept.`}
          confirmLabel="Delete"
          onConfirm={() => {
            const id = editing.rule.id;
            setEditing(null);
            void run(() => actions.deleteAlert(id));
          }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function ConditionLines({ conditions }: { conditions: AlertCondition[] }) {
  return (
    <ul className="alert-conditions">
      {conditions.map((c) => (
        <li key={c.label} className={c.held === true ? 'held' : c.held === false ? 'not-held' : 'na'}>
          {mark(c.held)} {c.label} {c.text}
        </li>
      ))}
    </ul>
  );
}

/** Newest first, 100 per page; a click opens the coin and acknowledges up to that entry. */
function AlertHistory({ store, missedSeqs, onOpen, onLogTrade }: { store: StoreApi<AlertsState>; missedSeqs: number[]; onOpen(symbol: string): void; onLogTrade: AlertsActions['logTrade'] }) {
  const history = useStore(store, (s) => s.history);
  const [more, setMore] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState<number[]>([]);

  const load = useCallback(
    async (before?: number) => {
      const count = () => store.getState().history.length;
      const was = before === undefined ? 0 : count();
      try {
        await store.getState().loadHistory(before);
        setProblem(null);
        setMore(count() - was >= PAGE && count() < KEPT);
      } catch (err) {
        setProblem(`History could not be read: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [store],
  );
  useEffect(() => void load(), [load]);

  const missed = new Set(missedSeqs);
  const pick = (entry: AlertEntry) => {
    onOpen(entry.symbol);
    void store.getState().ack(entry.seq).catch(() => {});
  };
  return (
    <>
      {problem && <p className="alerts-note">{problem}</p>}
      {history.length === 0 && !problem && <p className="muted alerts-empty">No alert has fired yet.</p>}
      <ul className="alert-history">
        {history.map((entry) => {
          const open = shown.includes(entry.seq);
          return (
            <li key={entry.seq} className={`alert-history-item${missed.has(entry.seq) ? ' missed' : ''}${entry.silent ? ' silent' : ''}`}>
              <span className="alert-history-time">{clockText(entry.t)}</span>
              <a
                className="alert-history-coin"
                href={buildCoinPath(entry.symbol)}
                onClick={(event) => {
                  // A plain click opens the coin here; Ctrl / middle click keep the browser's own behaviour.
                  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
                  event.preventDefault();
                  pick(entry);
                }}
              >
                {toBinanceSymbol(entry.symbol)}
              </a>
              <button type="button" className="alert-history-open" onClick={() => pick(entry)}>
                {!entry.title.startsWith(entry.ruleName) && <span className="alert-history-rule">{entry.ruleName}</span>}
                <span className="alert-history-title">{entry.kind === 'setup' && entry.conditions ? setupSummary(entry.title, entry.conditions) : entry.title}</span>
              </button>
              {onLogTrade && (
                <button type="button" className="icon-button" aria-label={`Log a trade from ${entry.title}`} title="Log a trade" onClick={() => onLogTrade(entry.symbol, entry.seq)}>
                  ✚
                </button>
              )}
              {entry.conditions && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${open ? 'Hide' : 'Show'} conditions of ${entry.title}`}
                  aria-expanded={open}
                  onClick={() => setShown((seqs) => (open ? seqs.filter((s) => s !== entry.seq) : [...seqs, entry.seq]))}
                >
                  {open ? '▾' : '▸'}
                </button>
              )}
              {open && entry.conditions && <ConditionLines conditions={entry.conditions} />}
            </li>
          );
        })}
      </ul>
      {more && history.length > 0 && (
        <button type="button" className="menu-button alerts-older" onClick={() => void load(history[history.length - 1]!.seq)}>
          Older
        </button>
      )}
    </>
  );
}
