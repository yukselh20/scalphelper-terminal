import {
  crowdCondition,
  dailyCondition,
  divergenceCondition,
  gainCondition,
  setupStage1,
  toBinanceSymbol,
  volumeCondition,
  type AlertCondition,
  type AlertRule,
  type AlertStatus,
  type Candle,
  type RatioKind,
  type RatioPeriod,
  type RatioPoint,
  type SetupParams,
  type Stage1Pick,
  type SymbolInfo,
  type TimeframeId,
  type WatchRow,
} from '@scalphelper/shared';
import { STALE_MS, groupTitle, type RecordItem } from './alertEngine';
import type { AlertStore } from './alertStore';
import type { Lane, RunOptions } from './budget';
import { OiLimitError, type Pair, type Timed } from './candleCache';
import type { MarketStore } from './store';

const MIN = 60_000;
const DAY = 86_400_000;
/** Admissions to a short list (and daily-open fetches) are counted over this window. */
const ADMISSION_WINDOW_MS = 5 * MIN;
const CANDLE_BARS = 499;
/** A check waits for the data it asked for at most this many rounds. */
const ROUNDS = 3;
/**
 * A coin's 1h series is asked for again an hour after its own last answer, not at the hour
 * boundary, so the refreshes of coins admitted together do not land in one 5 minutes with the
 * next admissions (the 7-day percentile hardly moves in an hour).
 */
const HOURLY_REFRESH_MS = 60 * MIN;
/** Fired-state of a coin that was short-listed as its rule was switched on: its next all-five reading is already seen. */
const ARMED = '*';

type SetupRule = Extract<AlertRule, { kind: 'setup' }>;

interface Deps {
  store: Pick<MarketStore, 'snapshot'>;
  symbols: { all(): SymbolInfo[] };
  /** Milliseconds since the last ticker frame of the stream. */
  tickerAgeMs(): number;
  ratios: { series(id: string, kind: RatioKind, period: RatioPeriod, lane: Lane, options?: RunOptions): Promise<Timed<RatioPoint[]>> };
  candles: { candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Timed<Candle[]>>; setExtraPins(owner: 'setup', pairs: Pair[]): void };
  /** Today's UTC 1D candle open (`/fapi/v1/klines` 1d limit 1, alerts lane). */
  dayOpen(id: string): Promise<{ openTime: number; open: number }>;
  rules: Pick<AlertStore, 'rules' | 'cooldown' | 'cooldownsOf' | 'setCooldown' | 'seen' | 'setSeen' | 'clearSeen' | 'flush'>;
  record(rule: AlertRule, items: RecordItem[], groupTitle?: string): unknown;
  now?(): number;
  log?(message: string): void;
}

/** One fetched piece of stage-2 data: the last answer, and why the last request failed. */
interface Held<T> {
  data?: T;
  /** When `data` was last answered. */
  at?: number;
  error?: string;
  inflight?: Promise<void>;
}

interface RuleState {
  /** Short-listed coins in admission order. */
  list: string[];
  /** Times of admissions and of daily-open fetches, for the per-5-minute caps. */
  admitted: number[];
  dayFetches: number[];
  /** Switched on during this run: coins short-listed in the first check count as already seen. */
  arming?: boolean;
  /** Per short-listed coin: the five conditions as last evaluated. */
  conditions: Map<string, AlertCondition[]>;
  note?: string;
  lastFiredAt?: number;
}

/**
 * Whether divergence `key` was confirmed after the `seen` one (its second pivot is later). With
 * oscillator "either", an older divergence of the other oscillator can show again when the younger
 * one is cancelled: that is not a new one.
 */
export function newerDivergence(seen: string, key: string): boolean {
  const pivot = (k: string) => Number(k.split(':')[2]);
  const before = pivot(seen);
  const after = pivot(key);
  return Number.isFinite(before) && Number.isFinite(after) && after > before;
}

const reasonOf = (err: unknown) => (err instanceof OiLimitError ? 'waiting for Binance limit' : 'no data');
const dropped = (err: unknown) => err instanceof Error && /no longer wanted/.test(err.message);

/**
 * The setup rules' funnel. Stage 1 (gain rank, volume) runs over the whole market from the
 * watchlist rows, for free. Coins passing it get today's daily open (one weight-1 request per coin
 * and UTC day); those that are green (red for short) enter the short list, at most `shortlistCap`
 * coins and at most that many admissions per 5 minutes. Only short-listed coins cost OI-history
 * requests (long/short 5m and 1h) and a candle series of the divergence timeframe, all in the
 * `alerts` lane. A setup fires on a new event: all five becoming true, or a new divergence while
 * the others hold; never again by time alone, nor after a restart for the divergence it already
 * fired for.
 */
export class SetupScanner {
  private readonly now: () => number;
  private readonly states = new Map<string, RuleState>();
  private readonly dayOpens = new Map<string, { openTime: number; open: number }>();
  private readonly dayInflight = new Map<string, Promise<void>>();
  private day = -1;
  private readonly r5 = new Map<string, Held<RatioPoint[]>>();
  private readonly r1 = new Map<string, Held<RatioPoint[]>>();
  private readonly bars = new Map<string, Held<Candle[]>>();
  private timer: NodeJS.Timeout | null = null;
  private pinned = '';
  /** Setup rules seen switched off: their fired-state is forgotten, and switching on arms them. */
  private readonly off = new Set<string>();

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  start(intervalMs = 5000): void {
    this.timer = setInterval(() => {
      this.check().catch((err) => this.deps.log?.(`Alerts: setup check failed: ${(err as Error).message}`));
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private stateOf(ruleId: string): RuleState {
    let s = this.states.get(ruleId);
    if (!s) {
      s = { list: [], admitted: [], dayFetches: [], conditions: new Map() };
      this.states.set(ruleId, s);
    }
    return s;
  }

  private setupRules(): SetupRule[] {
    return this.deps.rules.rules().filter((r): r is SetupRule => r.kind === 'setup');
  }

  /** One check: evaluates, and waits (up to a few rounds) for data it asked for that was missing. */
  async check(): Promise<void> {
    for (let round = 0; round < ROUNDS; round++) {
      const waits = this.pass(round === 0);
      if (waits.length === 0) break;
      await Promise.allSettled(waits);
      if (round === ROUNDS - 1) this.pass(false);
    }
    for (const s of this.states.values()) delete s.arming;
  }

  /** Returns the requests for missing data started in this pass. `refresh`: also ask for held data again. */
  private pass(refresh: boolean): Promise<void>[] {
    const now = this.now();
    const today = Math.floor(now / DAY) * DAY;
    if (today !== this.day) {
      this.day = today;
      this.dayOpens.clear();
    }
    const waits: Promise<void>[] = [];
    const rules = this.setupRules();
    const paused = this.deps.tickerAgeMs() > STALE_MS;
    const rows = new Map(this.deps.store.snapshot().map((r) => [r.id, r]));
    const symbols = this.deps.symbols.all();
    const info = new Map(symbols.map((s) => [s.id, s]));
    for (const rule of rules) {
      if (!rule.enabled) {
        this.states.delete(rule.id);
        if (!this.off.has(rule.id)) this.deps.rules.clearSeen(rule.id);
        this.off.add(rule.id);
        continue;
      }
      const state = this.stateOf(rule.id);
      if (this.off.delete(rule.id)) state.arming = true;
      if (paused) {
        state.note = 'paused: Binance stream down';
        continue;
      }
      delete state.note;
      this.runRule(rule, state, [...rows.values()], rows, symbols, info, now, today, refresh, waits);
    }
    for (const id of [...this.states.keys()]) if (!rules.some((r) => r.id === id && r.enabled)) this.states.delete(id);
    this.syncPins(rules);
    return waits;
  }

  private runRule(
    rule: SetupRule,
    state: RuleState,
    rowList: WatchRow[],
    rows: Map<string, WatchRow>,
    symbols: SymbolInfo[],
    info: Map<string, SymbolInfo>,
    now: number,
    today: number,
    refresh: boolean,
    waits: Promise<void>[],
  ): void {
    const p = rule.params;
    const market = rule.scope.kind === 'market' ? rule.scope.market : 'crypto';
    const picks = setupStage1(rowList, symbols, market, p);
    const pickOf = new Map(picks.map((pick) => [pick.symbol, pick]));
    state.admitted = state.admitted.filter((t) => t > now - ADMISSION_WINDOW_MS);
    state.dayFetches = state.dayFetches.filter((t) => t > now - ADMISSION_WINDOW_MS);

    // Conditions 1–3. A listed coin leaves when one is false; an unknown daily open (00:00 UTC) keeps it.
    const daily = (pick: Stage1Pick): AlertCondition => {
      const open = this.dayOpens.get(pick.symbol);
      const known = open && open.openTime === today ? open.open : null;
      return dailyCondition(rows.get(pick.symbol)?.price ?? null, known, p.side, info.get(pick.symbol)?.priceDecimals ?? 4);
    };
    for (const id of [...state.list]) {
      const pick = pickOf.get(id);
      if (!pick || daily(pick).held === false) this.leave(rule, state, id);
    }
    for (const pick of picks) {
      const listed = state.list.includes(pick.symbol);
      const room = state.list.length < p.shortlistCap && state.admitted.length < p.shortlistCap;
      if (!listed && !room) continue;
      const held = daily(pick).held;
      if (held === null) {
        const wait = this.fetchDayOpen(pick.symbol, state, p.shortlistCap, now);
        if (wait) waits.push(wait);
        continue;
      }
      if (!listed && held) {
        state.list.push(pick.symbol);
        state.admitted.push(now);
        if (state.arming && this.deps.rules.seen(rule.id, pick.symbol) === undefined) this.deps.rules.setSeen(rule.id, pick.symbol, ARMED);
      }
    }

    // Stage 2 for the short list, then the event rule.
    const fired: RecordItem[] = [];
    for (const id of state.list) {
      const pick = pickOf.get(id)!;
      waits.push(...this.fetchStage2(id, rule, refresh));
      const row = rows.get(id) ?? null;
      const crowd = this.crowd(id, p, row, info.get(id)?.fundingIntervalHours ?? null);
      const div = this.divergence(id, p);
      const conditions = [gainCondition(pick, p, market), volumeCondition(pick, p, market), daily(pick), crowd, { label: div.label, held: div.held, text: div.text }];
      state.conditions.set(id, conditions);
      const item = this.event(rule, state, id, conditions, div.divKey, now);
      if (item) fired.push(item);
    }
    if (fired.length > 0) {
      state.lastFiredAt = now;
      const name = p.side === 'long' ? 'Long setup' : 'Short setup';
      this.deps.record(rule, fired, fired.length > 1 ? groupTitle(name, fired.map((f) => f.symbol)) : undefined);
      // Saved at once: a crash in the next 10 s must not fire it again at the next start.
      this.deps.rules.flush();
    }
  }

  private leave(rule: SetupRule, state: RuleState, id: string): void {
    state.list = state.list.filter((s) => s !== id);
    state.conditions.delete(id);
    this.deps.rules.setSeen(rule.id, id, undefined);
  }

  /**
   * The event rule, on the fired-state saved in the alert store (so it holds across restarts). All
   * five true is an event when the last reading had one false, or when the divergence is a new one.
   * A coin already true when its rule was switched on is seen. An n/a condition leaves the state as
   * it was, so a fetch that failed for a moment is no new event. An event inside the cooldown is
   * dropped, and stays dropped: the state moves on all the same.
   */
  private event(rule: SetupRule, state: RuleState, id: string, conditions: AlertCondition[], divKey: string | null, now: number): RecordItem | null {
    if (conditions.some((c) => c.held === null)) return null;
    const all = conditions.every((c) => c.held === true);
    const seen = this.deps.rules.seen(rule.id, id);
    const key = divKey ?? '';
    // The newest divergence seen is kept: an older one showing again does not replace it.
    const keep = seen !== undefined && seen !== ARMED && !newerDivergence(seen, key);
    this.deps.rules.setSeen(rule.id, id, all ? (keep ? seen : key) : undefined);
    if (!all) return null;
    const isEvent = seen === undefined ? !state.arming : seen !== ARMED && newerDivergence(seen, key);
    if (!isEvent) return null;
    const saved = this.deps.rules.cooldown(rule.id, id);
    if (saved && now < saved.untilMs) return null;
    this.deps.rules.setCooldown(rule.id, id, now + rule.cooldownMs, divKey ?? undefined);
    const name = rule.params.side === 'long' ? 'Long setup' : 'Short setup';
    return { symbol: id, title: `${name} · ${toBinanceSymbol(id)}`, conditions };
  }

  /** One daily-open request per coin in flight; at most `cap` per rule in any 5 minutes. */
  private fetchDayOpen(id: string, state: RuleState, cap: number, now: number): Promise<void> | null {
    const running = this.dayInflight.get(id);
    if (running) return running;
    if (state.dayFetches.length >= cap) return null;
    state.dayFetches.push(now);
    const day = this.day;
    const promise = this.deps
      .dayOpen(id)
      .then((bar) => {
        // A bar of another day is no answer: asked again on the next check.
        if (this.day === day && bar.openTime === day && Number.isFinite(bar.open)) this.dayOpens.set(id, bar);
      })
      .catch(() => {})
      .finally(() => this.dayInflight.delete(id));
    this.dayInflight.set(id, promise);
    return promise;
  }

  private isListed(id: string): boolean {
    for (const s of this.states.values()) if (s.list.includes(id)) return true;
    return false;
  }

  /** Starts a request for one piece; returns its promise when the piece had no data (worth waiting for). */
  private fetchPiece<T>(map: Map<string, Held<T>>, key: string, refresh: boolean, run: () => Promise<Timed<T>>, maxAgeMs = 0): Promise<void> | null {
    let held = map.get(key);
    if (!held) {
      held = {};
      map.set(key, held);
    }
    if (held.inflight) return null;
    if (held.data !== undefined && (!refresh || this.now() - (held.at ?? 0) < maxAgeMs)) return null;
    const entry = held;
    const missing = entry.data === undefined;
    entry.inflight = run()
      .then((answer) => {
        entry.data = answer.data;
        entry.at = this.now();
        delete entry.error;
      })
      .catch((err) => {
        if (!dropped(err)) entry.error = reasonOf(err);
      })
      .finally(() => delete entry.inflight);
    return missing ? entry.inflight : null;
  }

  /** In order: the 5m long/short series, the candles of the divergence timeframe, the 1h series. */
  private fetchStage2(id: string, rule: SetupRule, refresh: boolean): Promise<void>[] {
    const p = rule.params;
    const wanted = { wanted: () => this.isListed(id) };
    const out = [
      this.fetchPiece(this.r5, id, refresh, () => this.deps.ratios.series(id, 'longShort', '5m', 'alerts', wanted)),
      this.fetchPiece(this.bars, `${id}|${p.divTf}`, refresh, () => this.deps.candles.candles(id, p.divTf, CANDLE_BARS, 'alerts')),
      p.confirmPercentile ? this.fetchPiece(this.r1, id, refresh, () => this.deps.ratios.series(id, 'longShort', '1h', 'alerts', wanted), HOURLY_REFRESH_MS) : null,
    ];
    return out.filter((w): w is Promise<void> => w !== null);
  }

  private crowd(id: string, p: SetupParams, row: WatchRow | null, hours: number | null): AlertCondition {
    const r5 = this.r5.get(id);
    const r1 = this.r1.get(id);
    const c = crowdCondition(r5?.data ?? null, p.confirmPercentile ? (r1?.data ?? null) : null, p, row, hours);
    if (c.held !== null || c.text !== 'n/a · loading') return c;
    const error = r5?.data === undefined ? r5?.error : r1?.error;
    return error ? { ...c, text: `n/a · ${error}` } : c;
  }

  private divergence(id: string, p: SetupParams): ReturnType<typeof divergenceCondition> {
    const held = this.bars.get(`${id}|${p.divTf}`);
    const c = divergenceCondition(held?.data ?? null, p);
    if (held?.data === undefined && held?.error) return { ...c, text: `n/a · ${held.error}` };
    return c;
  }

  /** Short-listed pairs of every rule stay live in the candle cache; data of coins no rule lists is let go. */
  private syncPins(rules: SetupRule[]): void {
    const pairs: Pair[] = [];
    const seen = new Set<string>();
    for (const rule of rules) {
      const state = this.states.get(rule.id);
      if (!state) continue;
      for (const id of state.list) {
        const key = `${id}|${rule.params.divTf}`;
        if (seen.has(key)) continue;
        seen.add(key);
        pairs.push({ symbol: id, interval: rule.params.divTf });
      }
    }
    const listed = new Set(pairs.map((p) => p.symbol));
    for (const map of [this.r5, this.r1]) for (const id of [...map.keys()]) if (!listed.has(id) && !map.get(id)!.inflight) map.delete(id);
    for (const key of [...this.bars.keys()]) if (!seen.has(key) && !this.bars.get(key)!.inflight) this.bars.delete(key);
    const signature = JSON.stringify(pairs);
    if (signature === this.pinned) return;
    this.pinned = signature;
    this.deps.candles.setExtraPins('setup', pairs);
  }

  status(): AlertStatus[] {
    const now = this.now();
    return this.setupRules().map((rule) => {
      const state = this.states.get(rule.id);
      const cooldowns = Object.entries(this.deps.rules.cooldownsOf(rule.id))
        .filter(([, c]) => c.untilMs > now)
        .map(([symbol, c]) => ({ symbol, untilMs: c.untilMs }));
      const shortlist = (state?.list ?? []).map((symbol) => ({ symbol, conditions: state!.conditions.get(symbol) ?? [] }));
      return {
        ruleId: rule.id,
        ...(state?.note ? { note: state.note } : {}),
        ...(state?.lastFiredAt !== undefined ? { lastFiredAt: state.lastFiredAt } : {}),
        cooldowns,
        shortlist,
      };
    });
  }
}
