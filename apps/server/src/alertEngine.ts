import {
  cleanParams,
  formatPrice,
  fundingText,
  getCheck,
  scopeSymbols,
  trendWindow,
  volumeRising,
  toBinanceSymbol,
  type AlertCondition,
  type AlertEntry,
  type AlertRule,
  type AlertStatus,
  type Candle,
  type CheckData,
  type FundingSample,
  type SymbolInfo,
  type TimeframeId,
  type WorkspaceFile,
} from '@scalphelper/shared';
import type { AlertHistory } from './alertHistory';
import type { AlertStore } from './alertStore';
import type { Lane } from './budget';
import type { Timed } from './candleCache';
import type { OiHistory } from './oiHistory';
import type { MarketStore } from './store';

/** Where fired entries go: the browser windows today, Telegram later. */
export interface Delivery {
  /** At least one browser window is connected. */
  connected(): boolean;
  deliver(entries: AlertEntry[], groupTitle?: string): void;
}

/** No price or funding is used that is older than this (a stream gap). */
export const STALE_MS = 10_000;
const MIN = 60_000;
const ERROR_LOG_EVERY_MS = MIN;
/** 30 closed 1m bars and the forming one, plus one spare: weight 1. */
const VOLUME_CANDLES = 32;

/**
 * Per rule and coin, the previous truth of a condition. A first reading arms silently, so a rule
 * created while coins already meet it fires for none of them.
 */
export class EdgeState {
  private readonly byRule = new Map<string, Map<string, boolean>>();

  step(ruleId: string, symbol: string, isTrue: boolean): 'first' | 'rose' | 'fell' | 'same' {
    let bySymbol = this.byRule.get(ruleId);
    if (!bySymbol) {
      bySymbol = new Map();
      this.byRule.set(ruleId, bySymbol);
    }
    const before = bySymbol.get(symbol);
    bySymbol.set(symbol, isTrue);
    if (before === undefined) return 'first';
    if (before === isTrue) return 'same';
    return isTrue ? 'rose' : 'fell';
  }

  forgetRule(ruleId: string): void {
    this.byRule.delete(ruleId);
  }
}

export interface RecordItem {
  symbol: string;
  title: string;
  conditions?: AlertCondition[];
  silent?: boolean;
}

/** '−0.050 %': three decimals, a real minus sign. */
const pct3 = (value: number) => `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)} %`;
/** '+6.1 %', '−12.0 %'. */
const signed1 = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} %`;
const round6 = (value: number) => Number(value.toFixed(6));
const short = (id: string) => toBinanceSymbol(id);

/** 'OI +5 % / 15m · 4 coins: A, B, C, …': one toast for one check of a rule that fired for several coins. */
export function groupTitle(summary: string, symbols: string[]): string {
  const names = symbols.slice(0, 3).map(short).join(', ');
  return `${summary} · ${symbols.length} coins: ${names}${symbols.length > 3 ? ', …' : ''}`;
}

function summaryOf(rule: AlertRule): string {
  switch (rule.kind) {
    case 'oiChange': {
      const sign = rule.params.direction === 'rise' ? '+' : rule.params.direction === 'fall' ? '−' : '±';
      return `OI ${sign}${rule.params.thresholdPct} % / ${rule.params.windowMin}m`;
    }
    case 'fundingLevel':
      return `Funding ${rule.params.comparison === 'atOrBelow' ? 'at or below' : 'at or above'} ${pct3(rule.params.per8hPct)} / 8h`;
    case 'fundingTrend':
      return `Funding trend ${rule.params.direction}`;
    default:
      return rule.name;
  }
}

interface Deps {
  store: Pick<MarketStore, 'snapshot' | 'price' | 'funding'>;
  symbols: { all(): SymbolInfo[] };
  /** Milliseconds since the last ticker frame of the stream. */
  tickerAgeMs(): number;
  oi: Pick<OiHistory, 'changePctOver' | 'setRetention'>;
  funding: { samples(id: string): FundingSample[] };
  /** 1m candles for "require volume rising" (the candle cache). */
  candles?: { candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Timed<Candle[]>> };
  rules: Pick<AlertStore, 'rules' | 'cooldown' | 'cooldownsOf' | 'setCooldown' | 'markFired' | 'onChange'>;
  history: Pick<AlertHistory, 'append'>;
  workspace: { get(): WorkspaceFile };
  delivery: Delivery;
  now?(): number;
  log?(message: string): void;
}

type Candidate = { symbol: string; title: string };

/**
 * The free alerts: price cross (every second), funding level (every 5 s), OI change (after each
 * OI sweep) and funding trend (after each funding sample). They read only what the server already
 * holds and make no Binance request, apart from a funding trend rule with "require volume rising"
 * (one 1m candle read per coin whose trend holds). Each fires on the change only, per rule and coin, outside the
 * coin's cooldown.
 */
export class AlertEngine {
  private readonly now: () => number;
  private readonly edge = new EdgeState();
  /** The last price seen per coin, for the cross; cleared on a stream gap. */
  private readonly prevPrice = new Map<string, number>();
  /** What each rule looked like when its edge state was built; a change re-arms it silently. */
  private readonly signatures = new Map<string, string>();
  private readonly notes = new Map<string, string>();
  private readonly lastFired = new Map<string, number>();
  private readonly errorLogged = new Map<string, number>();
  private timers: NodeJS.Timeout[] = [];
  private trendRunning = false;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  start(): void {
    this.updateRetention();
    this.deps.rules.onChange(() => this.updateRetention());
    this.timers.push(setInterval(() => this.checkPrice(), 1000), setInterval(() => this.checkFundingLevel(), 5000));
    for (const t of this.timers) t.unref?.();
  }

  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  private updateRetention(): void {
    const longest = Math.max(0, ...this.deps.rules.rules().flatMap((r) => (r.kind === 'oiChange' && r.enabled ? [r.params.windowMin] : [])));
    this.deps.oi.setRetention(Math.max(60 * MIN, longest > 0 ? (longest + 10) * MIN : 0));
  }

  /**
   * Appends each item to the history (delivered = a window is connected now), then hands the
   * non-silent ones to the delivery in one call.
   */
  record(rule: AlertRule, items: RecordItem[], group?: string): AlertEntry[] {
    const t = this.now();
    const delivered = this.deps.delivery.connected();
    const entries = items.map((item) =>
      this.deps.history.append({
        t,
        ruleId: rule.id,
        ruleName: rule.name,
        kind: rule.kind,
        symbol: item.symbol,
        title: item.title,
        ...(item.conditions ? { conditions: item.conditions } : {}),
        silent: item.silent ?? false,
        delivered,
      }),
    );
    const loud = entries.filter((e) => !e.silent);
    if (loud.length > 0) {
      this.lastFired.set(rule.id, t);
      this.deps.delivery.deliver(loud, group);
    }
    return entries;
  }

  status(): AlertStatus[] {
    const now = this.now();
    return this.deps.rules
      .rules()
      .filter((r) => r.kind === 'price' || r.kind === 'oiChange' || r.kind === 'fundingLevel' || r.kind === 'fundingTrend')
      .map((r) => {
        const note = this.notes.get(r.id);
        const last = this.lastFired.get(r.id) ?? r.firedAt;
        const cooldowns = Object.entries(this.deps.rules.cooldownsOf(r.id))
          .filter(([, c]) => c.untilMs > now)
          .map(([symbol, c]) => ({ symbol, untilMs: c.untilMs }));
        return { ruleId: r.id, ...(note ? { note } : {}), ...(last !== undefined ? { lastFiredAt: last } : {}), cooldowns };
      });
  }

  /** Enabled rules of a kind; a rule whose settings changed starts over (arms silently). */
  private rulesOf<K extends AlertRule['kind']>(kind: K): Extract<AlertRule, { kind: K }>[] {
    const out: Extract<AlertRule, { kind: K }>[] = [];
    for (const rule of this.deps.rules.rules()) {
      if (rule.kind !== kind) continue;
      const signature = JSON.stringify([rule.enabled, rule.scope, rule.params]);
      if (this.signatures.get(rule.id) !== signature) {
        this.signatures.set(rule.id, signature);
        this.edge.forgetRule(rule.id);
      }
      if (rule.enabled) out.push(rule as Extract<AlertRule, { kind: K }>);
      else this.notes.delete(rule.id);
    }
    return out;
  }

  private symbolsOf(rule: AlertRule): string[] {
    const scope = scopeSymbols(rule.scope, this.deps.symbols.all(), this.deps.workspace.get());
    if ('note' in scope) {
      this.notes.set(rule.id, scope.note);
      return [];
    }
    this.notes.delete(rule.id);
    return scope.ids;
  }

  /** A rule's step for one coin: fires on a rise outside the cooldown, which it then starts. */
  private edgeStep(rule: AlertRule, symbol: string, isTrue: boolean, title: () => string, out: Candidate[]): void {
    if (this.edge.step(rule.id, symbol, isTrue) !== 'rose') return;
    const now = this.now();
    const cooldown = this.deps.rules.cooldown(rule.id, symbol);
    if (cooldown && now < cooldown.untilMs) return;
    this.deps.rules.setCooldown(rule.id, symbol, now + rule.cooldownMs);
    out.push({ symbol, title: title() });
  }

  /** Runs one rule, logging a thrown error at most once a minute per rule; others go on. */
  private guarded(rule: AlertRule, fn: () => void): void {
    try {
      fn();
    } catch (err) {
      const now = this.now();
      if (now - (this.errorLogged.get(rule.id) ?? -Infinity) >= ERROR_LOG_EVERY_MS) {
        this.errorLogged.set(rule.id, now);
        this.deps.log?.(`Alerts: rule ${rule.name} (${rule.id}) failed: ${(err as Error).message}`);
      }
    }
  }

  private fire(rule: AlertRule, fired: Candidate[]): void {
    if (fired.length === 0) return;
    this.record(rule, fired, fired.length > 1 ? groupTitle(summaryOf(rule), fired.map((c) => c.symbol)) : undefined);
  }

  /** `previous < level ≤ current` (up) or mirrored, on the store's last price. Paused during a stream gap. */
  checkPrice(): void {
    const rules = this.rulesOf('price');
    if (this.deps.tickerAgeMs() > STALE_MS) {
      this.prevPrice.clear();
      for (const rule of rules) this.notes.set(rule.id, 'paused: Binance stream down');
      return;
    }
    const info = new Map(this.deps.symbols.all().map((s) => [s.id, s]));
    const seen = new Map<string, number>();
    for (const rule of rules) {
      this.guarded(rule, () => {
        const [symbol] = this.symbolsOf(rule);
        if (!symbol) return;
        const current = this.deps.store.price(symbol);
        if (current === null) return;
        seen.set(symbol, current);
        const previous = this.prevPrice.get(symbol);
        if (previous === undefined) return;
        const { level, direction, repeat } = rule.params;
        const crossed = direction === 'up' ? previous < level && level <= current : previous > level && level >= current;
        if (!crossed) return;
        const now = this.now();
        if (repeat) {
          const cooldown = this.deps.rules.cooldown(rule.id, symbol);
          if (cooldown && now < cooldown.untilMs) return;
          this.deps.rules.setCooldown(rule.id, symbol, now + rule.cooldownMs);
        }
        const decimals = info.get(symbol)?.priceDecimals ?? 4;
        this.record(rule, [{ symbol, title: `${short(symbol)} ${formatPrice(current, decimals)} crossed ${formatPrice(level, decimals)} ${direction === 'up' ? '↑' : '↓'}` }]);
        if (!repeat) this.deps.rules.markFired(rule.id, now);
      });
    }
    // Coins no enabled rule watched in this check are let go: a rule switched on later arms afresh.
    this.prevPrice.clear();
    for (const [symbol, price] of seen) this.prevPrice.set(symbol, price);
  }

  /** Predicted funding scaled to 8 h against the threshold, at 6 decimals. */
  checkFundingLevel(): void {
    const info = new Map(this.deps.symbols.all().map((s) => [s.id, s]));
    const now = this.now();
    for (const rule of this.rulesOf('fundingLevel')) {
      this.guarded(rule, () => {
        const fired: Candidate[] = [];
        const { comparison, per8hPct } = rule.params;
        const symbols = this.symbolsOf(rule);
        // Stale funding is skipped below; the panel says why.
        if (this.deps.tickerAgeMs() > STALE_MS) this.notes.set(rule.id, 'paused: Binance stream down');
        for (const symbol of symbols) {
          const funding = this.deps.store.funding(symbol);
          const hours = info.get(symbol)?.fundingIntervalHours;
          if (!funding || !hours || now - funding.at > STALE_MS || !Number.isFinite(funding.rate)) continue;
          const per8h = round6((funding.rate * 8) / hours);
          const held = comparison === 'atOrBelow' ? per8h <= per8hPct : per8h >= per8hPct;
          this.edgeStep(rule, symbol, held, () => `Funding ${fundingText(funding.rate, hours)} · ${comparison === 'atOrBelow' ? 'at or below' : 'at or above'} ${pct3(per8hPct)} / 8h`, fired);
        }
        this.fire(rule, fired);
      });
    }
  }

  /** OI change over the rule's window; a window the history does not cover yet changes nothing. */
  checkOi(): void {
    const now = this.now();
    for (const rule of this.rulesOf('oiChange')) {
      this.guarded(rule, () => {
        const fired: Candidate[] = [];
        const { windowMin, thresholdPct, direction } = rule.params;
        for (const symbol of this.symbolsOf(rule)) {
          const change = this.deps.oi.changePctOver(symbol, now, windowMin * MIN);
          if (change === null || !Number.isFinite(change)) continue;
          const held = direction === 'rise' ? change >= thresholdPct : direction === 'fall' ? change <= -thresholdPct : Math.abs(change) >= thresholdPct;
          this.edgeStep(rule, symbol, held, () => `OI ${signed1(change)} / ${windowMin}m`, fired);
        }
        this.fire(rule, fired);
      });
    }
  }

  /**
   * The Funding trend row's reading with the rule's inputs: long = falling, short = rising. With
   * "require volume rising", a coin whose trend holds also needs the last 15 closed 1m bars to
   * outweigh the 15 before; only those coins cost a candle read (weight 1, `alerts` lane, then kept
   * live by the kline stream). An unknown volume leaves the coin's state as it was.
   */
  async checkFundingTrend(): Promise<void> {
    const def = getCheck('fundingTrend');
    if (!def || this.trendRunning) return;
    this.trendRunning = true;
    try {
      const info = new Map(this.deps.symbols.all().map((s) => [s.id, s]));
      const rows = new Map(this.deps.store.snapshot().map((r) => [r.id, r]));
      for (const rule of this.rulesOf('fundingTrend')) {
        const readings: { symbol: string; held: boolean | null; title: string }[] = [];
        this.guarded(rule, () => {
          const { direction, window, minMove, stepShare, maxStep } = rule.params;
          const params = cleanParams(def, { window, minMove, stepShare, maxStep });
          for (const symbol of this.symbolsOf(rule)) {
            const samples = this.deps.funding.samples(symbol);
            const data: CheckData = { candles: {}, oi: {}, row: rows.get(symbol) ?? null, symbol: info.get(symbol) ?? null, rank: null, reasons: {}, ratios: {}, fundingHist: samples, depth: null };
            const result = def.evaluate(data, params);
            if (result.lean === 'na') continue;
            const held = direction === 'falling' ? result.lean === 'long' : direction === 'rising' ? result.lean === 'short' : result.lean === 'long' || result.lean === 'short';
            const hours = info.get(symbol)?.fundingIntervalHours ?? 8;
            const span = trendWindow(samples, hours, window);
            readings.push({ symbol, held, title: `Funding ${pct3(span[0]!.rate)} → ${pct3(span[span.length - 1]!.rate)} / ${hours}h · ${result.text}` });
          }
        });
        if (rule.params.requireVolume) {
          for (const reading of readings) {
            if (!reading.held) continue;
            reading.held = await this.volumeRisingOf(reading.symbol);
            if (reading.held === true) reading.title += ' · volume rising';
          }
        }
        this.guarded(rule, () => {
          const fired: Candidate[] = [];
          for (const r of readings) if (r.held !== null) this.edgeStep(rule, r.symbol, r.held, () => r.title, fired);
          this.fire(rule, fired);
        });
      }
    } finally {
      this.trendRunning = false;
    }
  }

  private async volumeRisingOf(symbol: string): Promise<boolean | null> {
    if (!this.deps.candles) return null;
    try {
      return volumeRising((await this.deps.candles.candles(symbol, '1m', VOLUME_CANDLES, 'alerts')).data);
    } catch {
      return null;
    }
  }
}
