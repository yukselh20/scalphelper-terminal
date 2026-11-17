import {
  ALERT_DEFAULTS,
  ALERT_INPUTS,
  ALERT_KINDS,
  DEFAULT_COOLDOWN_MS,
  FUTURES_LIST_ID,
  activeTab,
  toBinanceSymbol,
  validateRule,
  type AlertKind,
  type AlertRule,
  type AlertScope,
  type MarketFilter,
} from '@scalphelper/shared';
import { useEffect, useId, useState } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { directionFor } from '../lib/alertLines';
import { KIND_LABELS, marketLabel } from '../lib/alertText';
import type { TabsState } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { SymbolSearch } from './SymbolSearch';

export interface AlertFormActions {
  createAlert(rule: unknown): Promise<AlertRule>;
  updateAlert(id: string, rule: unknown): Promise<AlertRule>;
  askPermission(): Promise<void>;
}

type ScopeKind = AlertScope['kind'];
/** Field values while editing; numbers are kept as typed so a field can be empty. */
type Draft = Record<string, string | boolean>;

const NEW_KINDS = ALERT_KINDS.filter((k) => k !== 'setup');
const SCOPE_LABELS: Record<ScopeKind, string> = { coin: 'One coin', market: 'Market', list: 'List', tabs: 'Open tabs' };
const MARKETS: MarketFilter[] = ['crypto', 'tradfi', 'all'];
const OPTION_LABELS: Record<string, string> = {
  long: 'Long',
  short: 'Short',
  up: 'crosses up',
  down: 'crosses down',
  rise: 'rise',
  fall: 'fall',
  either: 'either',
  atOrBelow: 'at or below',
  atOrAbove: 'at or above',
  falling: 'falling',
  rising: 'rising',
  rsi: 'RSI',
  stoch: 'Stoch RSI',
  '4h': '4h',
  '1h': '1h',
};

/** The scopes a kind can watch, in the order offered. */
export function scopeKindsOf(kind: AlertKind): ScopeKind[] {
  if (kind === 'setup') return ['market'];
  if (kind === 'price') return ['coin'];
  if (kind === 'lean' || kind === 'crowdFlip') return ['tabs'];
  return ['coin', 'market', 'list'];
}

const toDraft = (kind: AlertKind, params: object): Draft =>
  Object.fromEntries(ALERT_INPUTS[kind].map((spec) => {
    const value = (params as Record<string, unknown>)[spec.key];
    return [spec.key, typeof value === 'boolean' ? value : String(value)];
  }));

function fromDraft(kind: AlertKind, draft: Draft): Record<string, unknown> {
  return Object.fromEntries(
    ALERT_INPUTS[kind].map((spec) => {
      const value = draft[spec.key];
      // An empty or unreadable number becomes NaN, which the validator refuses with the range.
      return [spec.key, spec.type === 'int' || spec.type === 'float' ? (value === '' ? Number.NaN : Number(value)) : value];
    }),
  );
}

interface Props {
  /** The rule to edit; a new rule when absent. */
  rule?: AlertRule;
  tabs: StoreApi<TabsState>;
  actions: AlertFormActions;
  onClose(): void;
}

/**
 * Creates or edits one rule. Checked with the shared validator before it is sent, so a range error
 * reads exactly as the server's; whatever the server still refuses is shown as it answers.
 */
export function AlertForm({ rule, tabs, actions, onClose }: Props) {
  const formId = useId();
  const lists = useStore(tabs, (s) => s.file.lists);
  const activeListId = useStore(tabs, (s) => s.file.activeListId);
  const marketFilter = useStore(tabs, (s) => s.workspace.settings.marketFilter);
  const tabCoin = useStore(tabs, (s) => activeTab(s.workspace).symbolId);
  const symbols = useWatchlistStore((s) => s.symbols);
  const rows = useWatchlistStore((s) => s.rows);

  /** What the watchlist shows: its user list, or the market filter of the futures list. */
  const defaultScope = (kind: AlertKind): AlertScope => {
    const allowed = scopeKindsOf(kind);
    if (allowed[0] === 'coin' && allowed.length === 1) return { kind: 'coin', symbol: tabCoin };
    if (allowed[0] === 'tabs') return { kind: 'tabs' };
    if (activeListId !== FUTURES_LIST_ID && allowed.includes('list') && lists.some((l) => l.id === activeListId)) return { kind: 'list', listId: activeListId };
    return { kind: 'market', market: marketFilter };
  };
  const defaultDraft = (kind: AlertKind, scope: AlertScope): Draft => {
    const draft = toDraft(kind, ALERT_DEFAULTS[kind]);
    // A new price alert starts at the coin's last price.
    if (kind === 'price') {
      const price = scope.kind === 'coin' ? rows[scope.symbol]?.price : null;
      draft.level = price != null ? String(price) : '';
    }
    return draft;
  };

  const [kind, setKind] = useState<AlertKind>(rule?.kind ?? 'oiChange');
  const [scope, setScope] = useState<AlertScope>(() => rule?.scope ?? defaultScope(kind));
  const [draft, setDraft] = useState<Draft>(() => (rule ? toDraft(rule.kind, rule.params) : defaultDraft(kind, scope)));
  const [name, setName] = useState(rule?.name ?? '');
  const [cooldown, setCooldown] = useState(String((rule?.cooldownMs ?? DEFAULT_COOLDOWN_MS[kind]) / 60_000));
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A price alert's direction follows the level against the price until the user picks one. */
  const [directionPicked, setDirectionPicked] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !picking) {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, picking]);

  const changeKind = (next: AlertKind) => {
    const nextScope = scopeKindsOf(next).includes(scope.kind) ? scope : defaultScope(next);
    setKind(next);
    setScope(nextScope);
    setDraft(defaultDraft(next, nextScope));
    setCooldown(String(DEFAULT_COOLDOWN_MS[next] / 60_000));
    setError(null);
  };
  const changeScopeKind = (next: ScopeKind) => {
    if (next === 'coin') setScope({ kind: 'coin', symbol: scope.kind === 'coin' ? scope.symbol : tabCoin });
    else if (next === 'list') setScope({ kind: 'list', listId: lists.find((l) => l.id === activeListId)?.id ?? lists[0]?.id ?? '' });
    else if (next === 'market') setScope({ kind: 'market', market: marketFilter });
    else setScope({ kind: 'tabs' });
  };

  const save = async () => {
    const params = fromDraft(kind, draft);
    const price = scope.kind === 'coin' ? rows[scope.symbol]?.price : null;
    const levelMoved = !rule || rule.kind !== 'price' || rule.params.level !== params.level;
    if (kind === 'price' && !directionPicked && levelMoved && price != null && (params.level as number) > 0) params.direction = directionFor(params.level as number, price);
    const body: Record<string, unknown> = {
      ...(rule ? { id: rule.id, enabled: rule.enabled, createdAt: rule.createdAt, ...(rule.firedAt !== undefined ? { firedAt: rule.firedAt } : {}) } : {}),
      kind,
      ...(name.trim() !== '' && kind !== 'setup' ? { name: name.trim() } : {}),
      scope,
      params,
      cooldownMs: cooldown === '' ? Number.NaN : Math.round(Number(cooldown) * 60_000),
    };
    // Coins the browser does not know yet are left to the server to judge.
    const known = new Set(Object.keys(symbols));
    if (scope.kind === 'coin') known.add(scope.symbol);
    const checked = validateRule(body, { symbols: known, lists: new Set(lists.map((l) => l.id)) });
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await actions.askPermission().catch(() => {});
      if (rule) await actions.updateAlert(rule.id, body);
      else await actions.createAlert(body);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  const field = (key: string) => `${formId}-${key}`;
  const title = rule ? `Edit ${rule.name}` : 'New alert';
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={title} className="dialog alert-form">
        <h2>{title}</h2>
        <form
          className="dialog-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="dialog-field">
            <label htmlFor={field('kind')}>Kind</label>
            <select id={field('kind')} value={kind} disabled={rule !== undefined} onChange={(e) => changeKind(e.target.value as AlertKind)}>
              {(rule ? [rule.kind] : NEW_KINDS).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          {kind !== 'setup' && (
            <div className="dialog-field">
              <label htmlFor={field('name')}>Name</label>
              <input id={field('name')} type="text" placeholder={KIND_LABELS[kind]} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          )}
          <div className="dialog-field">
            <label htmlFor={field('scope')}>Watch</label>
            <select id={field('scope')} value={scope.kind} disabled={scopeKindsOf(kind).length === 1} onChange={(e) => changeScopeKind(e.target.value as ScopeKind)}>
              {scopeKindsOf(kind).map((k) => (
                <option key={k} value={k}>
                  {SCOPE_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          {scope.kind === 'coin' && (
            <div className="dialog-field">
              <span>Coin</span>
              <button type="button" className="menu-button" onClick={() => setPicking(true)}>
                {toBinanceSymbol(scope.symbol)}
              </button>
            </div>
          )}
          {scope.kind === 'market' && (
            <div className="dialog-field">
              <label htmlFor={field('market')}>Market</label>
              <select id={field('market')} value={scope.market} onChange={(e) => setScope({ kind: 'market', market: e.target.value as MarketFilter })}>
                {MARKETS.map((m) => (
                  <option key={m} value={m}>
                    {marketLabel(m)}
                  </option>
                ))}
              </select>
            </div>
          )}
          {scope.kind === 'list' && (
            <div className="dialog-field">
              <label htmlFor={field('list')}>List</label>
              <select id={field('list')} value={scope.listId} onChange={(e) => setScope({ kind: 'list', listId: e.target.value })}>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {ALERT_INPUTS[kind].map((spec) => {
            const id = field(spec.key);
            // A setup rule keeps its side: the mirror rule is the other side.
            const locked = kind === 'setup' && spec.key === 'side';
            return (
              <div className="dialog-field" key={spec.key}>
                <label htmlFor={id}>{spec.label}</label>
                {spec.type === 'bool' ? (
                  <input id={id} type="checkbox" checked={Boolean(draft[spec.key])} onChange={(e) => setDraft({ ...draft, [spec.key]: e.target.checked })} />
                ) : spec.type === 'enum' ? (
                  <select
                    id={id}
                    value={String(draft[spec.key])}
                    disabled={locked}
                    onChange={(e) => {
                      if (spec.key === 'direction') setDirectionPicked(true);
                      setDraft({ ...draft, [spec.key]: e.target.value });
                    }}
                  >
                    {spec.options.map((o) => (
                      <option key={o} value={o}>
                        {OPTION_LABELS[o] ?? o}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={id}
                    type="number"
                    inputMode="decimal"
                    min={spec.min}
                    max={spec.max === Number.MAX_VALUE ? undefined : spec.max}
                    step={spec.type === 'int' ? 1 : 'any'}
                    value={String(draft[spec.key])}
                    onChange={(e) => setDraft({ ...draft, [spec.key]: e.target.value })}
                  />
                )}
              </div>
            );
          })}
          {!(kind === 'price' && draft.repeat !== true) && (
            <div className="dialog-field">
              <label htmlFor={field('cooldown')}>Cooldown (minutes)</label>
              <input id={field('cooldown')} type="number" inputMode="numeric" min={1} max={1440} step={1} value={cooldown} onChange={(e) => setCooldown(e.target.value)} />
            </div>
          )}
          {error && (
            <p role="alert" className="dialog-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <span className="spacer" />
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={busy}>
              Save
            </button>
          </div>
        </form>
      </div>
      {picking && (
        <SymbolSearch
          onPick={(symbol) => {
            setScope({ kind: 'coin', symbol });
            if (kind === 'price') setDraft({ ...draft, level: rows[symbol]?.price != null ? String(rows[symbol]!.price) : '' });
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  );
}
