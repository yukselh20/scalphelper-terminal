import type { SymbolInfo } from './types';
import type { MarketFilter } from './workspace';
import { FILE_LIMITS, activeLayout, type WorkspaceFile } from './workspaceFile';

// Alert rules: what the server checks around the clock and the browser delivers. Rules are plain
// data validated here, so the REST routes, the import and the file load share one validator.

export type AlertScope = { kind: 'coin'; symbol: string } | { kind: 'market'; market: MarketFilter } | { kind: 'list'; listId: string } | { kind: 'tabs' };

export type AlertKind = 'setup' | 'price' | 'oiChange' | 'fundingLevel' | 'fundingTrend' | 'lean' | 'crowdFlip';
export const ALERT_KINDS: AlertKind[] = ['setup', 'price', 'oiChange', 'fundingLevel', 'fundingTrend', 'lean', 'crowdFlip'];

export interface SetupParams {
  side: 'long' | 'short';
  topN: number;
  maxRank: number;
  /** 0 = not used. */
  minVolUsd: number;
  confirmPercentile: boolean;
  lowPct: number;
  highPct: number;
  days: number;
  divTf: '4h' | '1h';
  osc: 'rsi' | 'stoch' | 'either';
  hidden: boolean;
  fresh: number;
  right: number;
  left: number;
  min: number;
  max: number;
  zone: boolean;
  shortlistCap: number;
}
export interface PriceParams {
  level: number;
  direction: 'up' | 'down';
  repeat: boolean;
}
export interface OiChangeParams {
  windowMin: number;
  thresholdPct: number;
  direction: 'rise' | 'fall' | 'either';
}
export interface FundingLevelParams {
  comparison: 'atOrBelow' | 'atOrAbove';
  per8hPct: number;
}
export interface FundingTrendParams {
  direction: 'falling' | 'rising' | 'either';
  window: number;
  minMove: number;
  stepShare: number;
  maxStep: number;
  /** Fire only while the last 15 closed 1m bars carry more volume than the 15 before them. */
  requireVolume: boolean;
}
export type NoParams = Record<string, never>;

export interface AlertParams {
  setup: SetupParams;
  price: PriceParams;
  oiChange: OiChangeParams;
  fundingLevel: FundingLevelParams;
  fundingTrend: FundingTrendParams;
  lean: NoParams;
  crowdFlip: NoParams;
}

interface RuleOf<K extends AlertKind> {
  id: string;
  kind: K;
  name: string;
  enabled: boolean;
  scope: AlertScope;
  params: AlertParams[K];
  cooldownMs: number;
  createdAt: number;
  /** Set when a one-shot rule fired (it is then switched off). */
  firedAt?: number;
}
export type AlertRule = { [K in AlertKind]: RuleOf<K> }[AlertKind];

const HOUR = 3_600_000;

export const ALERT_DEFAULTS: AlertParams = {
  setup: {
    side: 'long',
    topN: 10,
    maxRank: 30,
    minVolUsd: 50_000_000,
    confirmPercentile: true,
    lowPct: 20,
    highPct: 80,
    days: 7,
    divTf: '4h',
    osc: 'either',
    hidden: true,
    fresh: 12,
    right: 2,
    left: 5,
    min: 5,
    max: 60,
    zone: false,
    shortlistCap: 15,
  },
  price: { level: 0, direction: 'up', repeat: false },
  oiChange: { windowMin: 15, thresholdPct: 5, direction: 'rise' },
  fundingLevel: { comparison: 'atOrBelow', per8hPct: -0.05 },
  fundingTrend: { direction: 'falling', window: 30, minMove: 0.05, stepShare: 60, maxStep: 50, requireVolume: false },
  lean: {},
  crowdFlip: {},
};

export const DEFAULT_COOLDOWN_MS: Record<AlertKind, number> = {
  setup: 4 * HOUR,
  price: HOUR,
  oiChange: HOUR,
  fundingLevel: HOUR,
  fundingTrend: HOUR,
  lean: HOUR,
  crowdFlip: HOUR,
};

export const ALERT_LIMITS = { enabledRules: 200, historyEntries: 2000, historyDays: 30, cooldownMinMs: 60_000, cooldownMaxMs: 86_400_000 };

export const SETUP_LONG_ID = 'setupLong';
export const SETUP_SHORT_ID = 'setupShort';

const DEFAULT_NAMES: Record<Exclude<AlertKind, 'setup'>, string> = {
  price: 'Price',
  oiChange: 'OI change',
  fundingLevel: 'Funding',
  fundingTrend: 'Funding trend',
  lean: 'Lean change',
  crowdFlip: 'Crowded side flip',
};
const setupName = (side: 'long' | 'short') => (side === 'long' ? 'Long setup' : 'Short setup');

/** The two built-in rules: Long on, Short off, both on the crypto market. */
export function defaultSetupRules(now: number): AlertRule[] {
  const rule = (id: string, side: 'long' | 'short', enabled: boolean): AlertRule => ({
    id,
    kind: 'setup',
    name: setupName(side),
    enabled,
    scope: { kind: 'market', market: 'crypto' },
    params: { ...ALERT_DEFAULTS.setup, side },
    cooldownMs: DEFAULT_COOLDOWN_MS.setup,
    createdAt: now,
  });
  return [rule(SETUP_LONG_ID, 'long', true), rule(SETUP_SHORT_ID, 'short', false)];
}

// ---- entries and status --------------------------------------------------------------------

/** One line of a setup alert. `held: null` = n/a (data missing); the text then gives the reason. */
export interface AlertCondition {
  label: string;
  held: boolean | null;
  text: string;
}

/** One history entry: one rule firing for one coin. */
export interface AlertEntry {
  seq: number;
  t: number;
  ruleId: string;
  ruleName: string;
  kind: AlertKind;
  symbol: string;
  title: string;
  conditions?: AlertCondition[];
  /** Logged without toast, sound or notification (a move back to neutral). */
  silent: boolean;
  /** A browser window was connected when it fired. */
  delivered: boolean;
}

export interface AlertStatus {
  ruleId: string;
  /** Why the rule checks nothing right now ('list removed', 'paused: Binance stream down'). */
  note?: string;
  lastFiredAt?: number;
  cooldowns: { symbol: string; untilMs: number }[];
  /** Setup rules: the short list, each coin with its five conditions as last evaluated. */
  shortlist?: { symbol: string; conditions: AlertCondition[] }[];
}

// ---- validation ----------------------------------------------------------------------------

type Spec =
  | { key: string; label: string; type: 'int' | 'float'; min: number; max: number }
  | { key: string; label: string; type: 'bool' }
  | { key: string; label: string; type: 'enum'; options: readonly string[] };

const int = (key: string, label: string, min: number, max: number): Spec => ({ key, label, type: 'int', min, max });
const float = (key: string, label: string, min: number, max: number): Spec => ({ key, label, type: 'float', min, max });
const bool = (key: string, label: string): Spec => ({ key, label, type: 'bool' });
const oneOf = (key: string, label: string, options: readonly string[]): Spec => ({ key, label, type: 'enum', options });

/** The inputs of each kind with their ranges; the Alerts form shows the same ranges. */
export const ALERT_INPUTS: Record<AlertKind, Spec[]> = {
  setup: [
    oneOf('side', 'Side', ['long', 'short']),
    int('topN', 'Top N by 24h %', 1, 50),
    int('maxRank', 'Volume rank at most', 1, 500),
    float('minVolUsd', 'Or 24h volume at least ($)', 0, 1e12),
    bool('confirmPercentile', 'Confirm with 7-day percentile'),
    int('lowPct', 'Crowded short at or below percentile', 1, 50),
    int('highPct', 'Crowded long at or above percentile', 50, 99),
    int('days', 'Days of hourly history', 1, 7),
    oneOf('divTf', 'Divergence timeframe', ['4h', '1h']),
    oneOf('osc', 'Oscillator', ['rsi', 'stoch', 'either']),
    bool('hidden', 'Hidden divergences'),
    int('fresh', 'Counts for (bars)', 1, 200),
    int('right', 'Confirm after (bars)', 1, 10),
    int('left', 'Bars before pivot', 1, 50),
    int('min', 'Min bars between pivots', 1, 200),
    int('max', 'Max bars between pivots', 2, 500),
    bool('zone', 'Only from extreme zone'),
    int('shortlistCap', 'Short list cap', 1, 30),
  ],
  price: [float('level', 'Level', 0, Number.MAX_VALUE), oneOf('direction', 'Direction', ['up', 'down']), bool('repeat', 'Repeat')],
  oiChange: [int('windowMin', 'Window (minutes)', 5, 60), float('thresholdPct', 'Threshold (%)', 0.1, 100), oneOf('direction', 'Direction', ['rise', 'fall', 'either'])],
  fundingLevel: [oneOf('comparison', 'Comparison', ['atOrBelow', 'atOrAbove']), float('per8hPct', 'Threshold (% / 8h)', -10, 10)],
  fundingTrend: [
    oneOf('direction', 'Direction', ['falling', 'rising', 'either']),
    int('window', 'Window (minutes)', 10, 120),
    float('minMove', 'Least move (% / 8h)', 0.001, 1),
    int('stepShare', 'Steps in its direction (%)', 50, 100),
    int('maxStep', 'Largest step (% of the move)', 10, 100),
    bool('requireVolume', 'Require volume rising'),
  ],
  lean: [],
  crowdFlip: [],
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const BANNED = /buy|sell/i;
const ID_LENGTH = 64;

function cleanParams(kind: AlertKind, raw: unknown): { params: Record<string, unknown> } | { error: string } {
  const given = isObject(raw) ? raw : {};
  const defaults = ALERT_DEFAULTS[kind] as unknown as Record<string, unknown>;
  const params: Record<string, unknown> = {};
  for (const spec of ALERT_INPUTS[kind]) {
    const value = given[spec.key];
    if (value === undefined) {
      params[spec.key] = defaults[spec.key];
      continue;
    }
    if (spec.type === 'bool') {
      if (typeof value !== 'boolean') return { error: `${spec.label}: on or off` };
    } else if (spec.type === 'enum') {
      if (typeof value !== 'string' || !spec.options.includes(value)) return { error: `${spec.label}: one of ${spec.options.join(', ')}` };
    } else {
      const ok = typeof value === 'number' && Number.isFinite(value) && value >= spec.min && value <= spec.max && (spec.type === 'float' || Number.isInteger(value));
      if (!ok) return { error: spec.max === Number.MAX_VALUE ? `${spec.label}: a number` : `${spec.label}: ${spec.min} to ${spec.max}` };
    }
    params[spec.key] = value;
  }
  if (kind === 'price' && !((params.level as number) > 0)) return { error: 'Level: a price above 0' };
  return { params };
}

function cleanScope(kind: AlertKind, raw: unknown, ctx: { symbols: Set<string>; lists: Set<string> }): { scope: AlertScope } | { error: string } {
  if (!isObject(raw)) return { error: 'scope missing' };
  let scope: AlertScope;
  switch (raw.kind) {
    case 'coin':
      if (typeof raw.symbol !== 'string' || !ctx.symbols.has(raw.symbol)) return { error: `unknown symbol '${String(raw.symbol)}'` };
      scope = { kind: 'coin', symbol: raw.symbol };
      break;
    case 'market':
      if (raw.market !== 'crypto' && raw.market !== 'tradfi' && raw.market !== 'all') return { error: `unknown market '${String(raw.market)}'` };
      scope = { kind: 'market', market: raw.market };
      break;
    case 'list':
      if (typeof raw.listId !== 'string' || !ctx.lists.has(raw.listId)) return { error: `unknown list '${String(raw.listId)}'` };
      scope = { kind: 'list', listId: raw.listId };
      break;
    case 'tabs':
      scope = { kind: 'tabs' };
      break;
    default:
      return { error: 'unknown scope' };
  }
  if (kind === 'setup' && scope.kind !== 'market') return { error: 'a setup rule watches a market' };
  if ((kind === 'lean' || kind === 'crowdFlip') && scope.kind !== 'tabs') return { error: 'this alert watches the open tabs' };
  if (kind !== 'lean' && kind !== 'crowdFlip' && scope.kind === 'tabs') return { error: 'the open tabs are only for lean and crowded side alerts' };
  if (kind === 'price' && scope.kind !== 'coin') return { error: 'a price alert watches one coin' };
  return { scope };
}

/**
 * A rule from untrusted input (REST body, import, the saved file). Missing params are filled from
 * the defaults; out-of-range values are refused, not clamped. A missing `id` is '' and a missing
 * `createdAt` 0: the store gives them.
 */
export function validateRule(raw: unknown, ctx: { symbols: Set<string>; lists: Set<string> }): { ok: true; rule: AlertRule } | { ok: false; error: string } {
  if (!isObject(raw)) return { ok: false, error: 'not a rule' };
  const kind = raw.kind as AlertKind;
  if (!ALERT_KINDS.includes(kind)) return { ok: false, error: `unknown alert kind '${String(raw.kind)}'` };
  const scope = cleanScope(kind, raw.scope, ctx);
  if ('error' in scope) return { ok: false, error: scope.error };
  const params = cleanParams(kind, raw.params);
  if ('error' in params) return { ok: false, error: params.error };

  let name: string;
  if (raw.name === undefined) name = kind === 'setup' ? setupName(params.params.side as 'long' | 'short') : DEFAULT_NAMES[kind];
  else if (typeof raw.name !== 'string') return { ok: false, error: 'name: text' };
  else name = raw.name.trim();
  if (name === '') return { ok: false, error: 'name: empty' };
  if (name.length > FILE_LIMITS.nameLength) return { ok: false, error: `name: at most ${FILE_LIMITS.nameLength} characters` };
  if (BANNED.test(name)) return { ok: false, error: 'name: alerts point at a coin, they never say buy or sell' };

  const cooldownMs = raw.cooldownMs ?? DEFAULT_COOLDOWN_MS[kind];
  if (typeof cooldownMs !== 'number' || !Number.isInteger(cooldownMs) || cooldownMs < ALERT_LIMITS.cooldownMinMs || cooldownMs > ALERT_LIMITS.cooldownMaxMs) {
    return { ok: false, error: 'cooldown: 1 minute to 24 hours' };
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') return { ok: false, error: 'enabled: on or off' };
  const id = typeof raw.id === 'string' && raw.id.length > 0 && raw.id.length <= ID_LENGTH ? raw.id : '';
  if (raw.id !== undefined && id === '') return { ok: false, error: 'id: bad' };
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0;
  const rule = { id, kind, name, enabled: raw.enabled ?? true, scope: scope.scope, params: params.params, cooldownMs, createdAt } as AlertRule;
  if (typeof raw.firedAt === 'number' && Number.isFinite(raw.firedAt)) rule.firedAt = raw.firedAt;
  return { ok: true, rule };
}

// ---- export --------------------------------------------------------------------------------

export const ALERTS_EXPORT_FORMAT = 'scalphelper-alerts';

/** Rules as stored (a fired one-shot keeps `firedAt`, so it stays off); no cooldowns, no history. */
export function alertsExport(rules: AlertRule[]): { format: typeof ALERTS_EXPORT_FORMAT; version: 1; rules: AlertRule[] } {
  return { format: ALERTS_EXPORT_FORMAT, version: 1, rules };
}

/** Checks the format and version only; the store validates the rules one by one. */
export function parseAlertsExport(raw: unknown): { ok: true; rules: unknown[] } | { ok: false; error: string } {
  if (!isObject(raw) || raw.format !== ALERTS_EXPORT_FORMAT) return { ok: false, error: 'not a ScalpHelper alerts file' };
  if (raw.version !== 1) return { ok: false, error: `alerts file version ${String(raw.version)} is not supported` };
  if (!Array.isArray(raw.rules)) return { ok: false, error: 'the file has no rules' };
  return { ok: true, rules: raw.rules };
}

// ---- scopes --------------------------------------------------------------------------------

/** The coins of the active layout's tabs, each once, in tab order. */
export function tabSymbols(file: WorkspaceFile): string[] {
  return [...new Set(activeLayout(file).state.tabs.map((t) => t.symbolId))];
}

/** The listed coins a rule's scope covers now, or why it covers none. */
export function scopeSymbols(scope: AlertScope, symbols: SymbolInfo[], file: WorkspaceFile): { ids: string[] } | { note: string } {
  const listed = new Set(symbols.map((s) => s.id));
  switch (scope.kind) {
    case 'coin':
      return listed.has(scope.symbol) ? { ids: [scope.symbol] } : { note: 'symbol no longer listed' };
    case 'market':
      return { ids: symbols.filter((s) => scope.market === 'all' || s.kind === scope.market).map((s) => s.id) };
    case 'list': {
      const list = file.lists.find((l) => l.id === scope.listId);
      return list ? { ids: list.symbols.filter((id) => listed.has(id)) } : { note: 'list removed' };
    }
    case 'tabs':
      return { ids: tabSymbols(file).filter((id) => listed.has(id)) };
  }
}
