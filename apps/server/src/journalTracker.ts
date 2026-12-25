import {
  checkStop,
  finishByHand,
  finishByTime,
  fundingPaid,
  hasHour,
  isOpen,
  JOURNAL,
  minuteOf,
  netPct,
  startWalk,
  stopPctOf,
  tradeResult,
  TRADE_HORIZONS,
  validateTradeInput,
  walkBars,
  walkRange,
  type Candle,
  type FundingSample,
  type PriceRange,
  type TradeContext,
  type TradeView,
  type Walk,
} from '@scalphelper/shared';
import { BTC_ID, contextWithout, type JournalContext } from './journalContext';
import type { CloseAsk, JournalEvent, JournalRecord, JournalStore } from './journalStore';

const MIN = 60_000;
const HOUR = 60 * MIN;
const TICK_MS = 1000;
/** The candles are read this long after each full minute. */
const CHECK_AT_MS = 3000;
/** Without a price for this long, part of the minute was not watched. */
const GAP_MS = 5000;
/** A candle without a later one counts as closed only after this long, so a fast PC clock is harmless. */
const LONE_CLOSED_MS = 5 * MIN;
/** Binance publishes a settlement a little after the hour. */
const FUNDING_DELAY_MS = 2 * MIN;
/** How long a click waits for the candles before it is answered. */
const ANSWER_MS = 10_000;
const MAX_BARS = 1500;

export interface KlineQuery {
  startTime?: number;
  endTime?: number;
  limit: number;
}

interface Deps {
  store: Pick<JournalStore, 'append' | 'get' | 'all'>;
  context: Pick<JournalContext, 'moment' | 'capture'>;
  /** The live last price. */
  price(id: string): number | null;
  symbols: { has(id: string): boolean };
  /** 1m candles, alerts lane. */
  klines(id: string, query: KlineQuery): Promise<Candle[]>;
  /** Settled funding in [startTime, endTime], percent, alerts lane. */
  fundingRates(id: string, startTime: number, endTime: number): Promise<FundingSample[]>;
  log(message: string): void;
  /** Binance's time, never the PC's; null when no price came in lately. */
  now(): number | null;
}

export type JournalAnswer = { status: 200; trade: TradeView } | { status: 400 | 404 | 409 | 500 | 503; error: string };

interface Ticks extends PriceRange {
  minute: number;
  lastAt: number;
}

interface Track {
  walk: Walk;
  /** The live prices of the current minute; null while none was seen. */
  ticks: Ticks | null;
  /** What was seen in the entry's minute once it is over, until it is saved. */
  entryRange: PriceRange | null;
  rangeWalked: boolean;
  /** Read by this run of the app, waiting to be saved. */
  context: TradeContext | null;
  capturing: boolean;
  funding: { upTo: number; rates: FundingSample[] } | null;
  lock: Promise<unknown>;
  problem: string | null;
}

const NO_TIME = { status: 503, error: "Binance's time is not known right now. Try again in a moment." } as const;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Follows every logged trade to its end. Exits come from closed 1m candles, read once a minute, so a
 * trade ends the same way whether the app was open or closed. Live prices are used for three things:
 * the entry, a close by hand, and the minutes those two fall in, whose candles also hold prices
 * from outside the trade. It never sends an order.
 */
export class JournalTracker {
  private readonly tracks = new Map<string, Track>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private checkedMinute = 0;

  constructor(private readonly deps: Deps) {}

  /** Binance's time. Work that needs it stops here while it is unknown, and is retried. */
  private now(): number {
    const now = this.deps.now();
    if (now === null) throw new Error("Binance's time is not known right now");
    return now;
  }

  /** Takes up the unfinished trades of the last run, then watches once a second. */
  start(): void {
    for (const record of this.deps.store.all()) if (!this.finished(record)) this.track(record);
    void this.check();
    this.timer = setInterval(() => {
      this.tick();
      const now = this.deps.now();
      if (now !== null && minuteOf(now) !== this.checkedMinute && now - minuteOf(now) >= CHECK_AT_MS) void this.check();
    }, TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.tick();
    // What was seen of an entry's minute is lost with the process: keep it, as not complete.
    for (const [id, track] of this.tracks) {
      const record = this.deps.store.get(id);
      if (!record || record.entryRange || record.closeAsk || !track.ticks || track.ticks.minute !== minuteOf(record.view.t)) continue;
      try {
        this.deps.store.append({ type: 'entryRange', tradeId: id, range: { hi: track.ticks.hi, lo: track.ticks.lo, complete: false } });
      } catch {
        // Logged by the store; the next start then treats the minute as not watched.
      }
    }
  }

  /** One look at the live prices of the trades still running. */
  tick(): void {
    const now = this.deps.now();
    // No fresh price either.
    if (now === null) return;
    for (const [id, track] of this.tracks) {
      const record = this.deps.store.get(id)!;
      if (record.view.exit || record.closeAsk) continue;
      const price = this.deps.price(record.view.symbol);
      const minute = minuteOf(now);
      const held = track.ticks;
      if (held && held.minute !== minute) {
        if (held.minute === minuteOf(record.view.t)) track.entryRange ??= { hi: held.hi, lo: held.lo, complete: held.complete && now - held.lastAt <= GAP_MS };
        const watched = now - held.lastAt <= GAP_MS;
        track.ticks = price === null ? null : { minute, hi: price, lo: price, complete: watched, lastAt: now };
      } else if (price !== null) {
        if (!held) track.ticks = { minute, hi: price, lo: price, complete: false, lastAt: now };
        else {
          if (now - held.lastAt > GAP_MS) held.complete = false;
          held.hi = Math.max(held.hi, price);
          held.lo = Math.min(held.lo, price);
          held.lastAt = now;
        }
      }
    }
  }

  /** Everything that is due for every unfinished trade. A failure is retried a minute later. */
  async check(): Promise<void> {
    const started = this.deps.now();
    if (started === null) return;
    this.checkedMinute = minuteOf(started);
    await Promise.all(
      [...this.tracks.keys()].map(async (id) => {
        const track = this.tracks.get(id)!;
        try {
          await this.settle(id);
          track.problem = null;
        } catch (err) {
          if (track.problem === message(err)) return;
          track.problem = message(err);
          this.deps.log(`Journal: ${this.deps.store.get(id)?.view.symbol} could not be followed, trying again each minute: ${track.problem}`);
        }
      }),
    );
  }

  async log(raw: unknown): Promise<JournalAnswer> {
    const input = validateTradeInput(raw);
    if (!input.ok) return { status: 400, error: input.error };
    const { id, symbol, side, mode, stop, target } = input.value;
    const again = this.deps.store.get(id);
    if (again) return { status: 200, trade: again.view };
    if (!this.deps.symbols.has(symbol)) return { status: 400, error: `Unknown symbol: ${symbol.slice(0, 40)}` };

    // The entry is this moment, whatever has to be waited for below.
    const live = this.live(symbol);
    if ('error' in live) return live;
    const { t } = live;
    const refused = checkStop(side, live.price, stop, target);
    if (refused) return { status: 400, error: refused };
    const moment = this.deps.context.moment(symbol);

    const holder = () => this.deps.store.all().find((r) => r.view.symbol === symbol && r.view.mode === mode && isOpen(r.view));
    const held = holder();
    // It may have ended while the app was closed, or since the last look at the candles.
    if (held) await this.answerSoon(this.settle(held.view.id));
    const same = this.deps.store.get(id);
    if (same) return { status: 200, trade: same.view };
    if (holder()) return { status: 409, error: `A ${mode} trade on this coin is still open. Close it first.` };

    const { price: entry, btc: btcEntry } = live;
    try {
      this.deps.store.append({ type: 'open', trade: { ...input.value, t, entry, btcEntry, stopPct: stopPctOf(side, entry, stop) }, fast: moment.fast });
    } catch (err) {
      return { status: 500, error: message(err) };
    }
    const record = this.deps.store.get(id)!;
    const track = this.track(record);
    track.ticks = { minute: minuteOf(t), hi: entry, lo: entry, complete: true, lastAt: t };
    track.capturing = true;
    void this.deps.context
      .capture(symbol, t, moment)
      .catch((err) => contextWithout(moment.fast, message(err), this.deps.now() ?? t))
      .then((context) => {
        track.context = context;
        track.capturing = false;
        return this.settle(id);
      })
      .catch((err) => this.deps.log(`Journal: ${message(err)}`));
    return { status: 200, trade: record.view };
  }

  /** Closes at the live price, unless the stop or target was touched before. */
  async close(id: string): Promise<JournalAnswer> {
    const record = this.deps.store.get(id);
    if (!record) return { status: 404, error: 'No such trade' };
    const { view } = record;
    if (view.void) return { status: 409, error: 'This trade is void' };
    if (view.exit) return { status: 409, error: `This trade is already closed (${view.exit.kind})` };
    const live = this.live(view.symbol);
    if (!record.closeAsk && 'error' in live) return live;
    if (!record.closeAsk && !('error' in live) && live.t < view.t + JOURNAL.holdMs) {
      this.tick();
      const { t } = live;
      const ticks = this.tracks.get(id)?.ticks;
      const seen = ticks && ticks.minute === minuteOf(t) ? ticks : { hi: live.price, lo: live.price, complete: false };
      const ask: CloseAsk = { t, price: live.price, btc: live.btc, range: { hi: Math.max(seen.hi, live.price), lo: Math.min(seen.lo, live.price), complete: seen.complete } };
      try {
        this.deps.store.append({ type: 'closeAsk', tradeId: id, ask });
      } catch (err) {
        return { status: 500, error: message(err) };
      }
    }
    await this.answerSoon(this.settle(id));
    return { status: 200, trade: view };
  }

  async voidTrade(id: string, rawReason: unknown): Promise<JournalAnswer> {
    const record = this.deps.store.get(id);
    if (!record) return { status: 404, error: 'No such trade' };
    const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
    if (reason === '' || reason.length > JOURNAL.noteLength) return { status: 400, error: `Say why it is void, in at most ${JOURNAL.noteLength} characters` };
    const t = this.deps.now();
    if (t === null) return NO_TIME;
    if (record.view.void) return { status: 409, error: 'This trade is already void' };
    if (t - record.view.t > JOURNAL.voidWindowMs) return { status: 409, error: 'A trade can be voided only in the first 5 minutes. Close it instead.' };
    const ended = (): JournalAnswer | null =>
      record.view.exit || record.closeAsk ? { status: 409, error: `Only an open trade can be voided; this one ended${record.view.exit ? ` (${record.view.exit.kind})` : ''}` } : null;
    if (ended()) return ended()!;
    this.tick();
    const checked = await this.answerSoon(this.settle(id));
    if (ended()) return ended()!;
    const track = this.tracks.get(id);
    if (!checked || !track || track.walk.nextMs < minuteOf(t)) return { status: 503, error: 'The stop could not be checked against the candles. Try again.' };
    // The minute still running: the live prices seen in it.
    if (track.ticks) {
      const probe = { ...track.walk };
      if (track.entryRange && !track.rangeWalked) walkRange(probe, track.entryRange, t);
      walkRange(probe, track.ticks, t);
      if (probe.exit) return { status: 409, error: `The ${(probe.exit as { kind: string }).kind} was already touched, so this trade cannot be voided` };
    }
    try {
      this.deps.store.append({ type: 'void', tradeId: id, t, reason });
    } catch (err) {
      return { status: 500, error: message(err) };
    }
    return { status: 200, trade: record.view };
  }

  /** The live price of the coin and of BTC with Binance's time, or why there is none. */
  private live(symbol: string): { t: number; price: number; btc: number } | { status: 503; error: string } {
    const price = this.deps.price(symbol);
    const btc = this.deps.price(BTC_ID);
    const t = this.deps.now();
    if (t === null || price === null || btc === null || !(price > 0) || !(btc > 0)) return { status: 503, error: 'No live price from Binance right now. Try again in a moment.' };
    return { t, price, btc };
  }

  private finished({ view }: JournalRecord): boolean {
    return view.exit !== null && view.result !== null && view.context !== null && TRADE_HORIZONS.every(({ id }) => view.horizons[id]);
  }

  private track({ view }: JournalRecord): Track {
    const track: Track = { walk: startWalk(view), ticks: null, entryRange: null, rangeWalked: false, context: null, capturing: false, funding: null, lock: Promise.resolve(), problem: null };
    this.tracks.set(view.id, track);
    return track;
  }

  /** True when the work finished in time and without an error; the work goes on either way. */
  private answerSoon(work: Promise<void>): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ANSWER_MS);
      work.then(
        () => resolve(true),
        () => resolve(false),
      ).finally(() => clearTimeout(timer));
    });
  }

  /** Does all that is due for one trade, one run at a time. */
  private settle(id: string): Promise<void> {
    const track = this.tracks.get(id);
    const record = this.deps.store.get(id);
    if (!track || !record) return Promise.resolve();
    const run = track.lock.then(() => this.work(id, track, record));
    track.lock = run.catch(() => {});
    return run;
  }

  private async work(id: string, track: Track, record: JournalRecord): Promise<void> {
    const { view } = record;
    const append = (event: JournalEvent) => this.deps.store.append(event);
    if (!view.context && !track.capturing) {
      append({ type: 'context', tradeId: id, context: track.context ?? contextWithout(view.fast, 'the app was closed before it was read', this.now()) });
    }
    if (!view.exit) {
      await this.walkOn(id, track, record);
      if (track.walk.exit) append({ type: 'exit', tradeId: id, exit: track.walk.exit });
    }
    const exit = view.exit as TradeView['exit'];
    if (exit && !view.result) {
      const rates = await this.funding(track, view, exit.t);
      const btc = exit.kind === 'manual' ? record.closeAsk!.btc : await this.lastClose(BTC_ID, exit.t);
      if (rates && btc !== null) append({ type: 'result', tradeId: id, result: tradeResult(view, exit.price, btc, fundingPaid(view.side, rates, view.t, exit.t)) });
    }
    for (const { id: horizon, min } of TRADE_HORIZONS) {
      const at = view.t + min * MIN;
      if (view.horizons[horizon] || this.now() < at) continue;
      const rates = await this.funding(track, view, at);
      const price = rates && (await this.lastClose(view.symbol, at));
      if (!rates || price === null) continue;
      const fundingPct = fundingPaid(view.side, rates, view.t, at);
      append({ type: 'horizon', tradeId: id, horizon, result: { price, fundingPct, netPct: netPct(view.side, view.entry, price, fundingPct) } });
    }
    if (this.finished(record)) this.tracks.delete(id);
  }

  /** Brings the walk up to the last closed candle, or to the manual close. */
  private async walkOn(id: string, track: Track, record: JournalRecord): Promise<void> {
    const { view, closeAsk: ask } = record;
    const { walk } = track;
    const entryMinute = minuteOf(view.t);
    const askMinute = ask ? minuteOf(ask.t) : Infinity;
    if (askMinute > entryMinute) {
      if (minuteOf(this.now()) === entryMinute) return;
      if (!record.entryRange) {
        // The next tick would hand it over; without any, the app was closed in that minute.
        if (!track.entryRange && track.ticks?.minute === entryMinute) this.tick();
        const range = track.entryRange ?? { hi: view.entry, lo: view.entry, complete: false };
        this.deps.store.append({ type: 'entryRange', tradeId: id, range });
      }
      if (!track.rangeWalked) {
        walkRange(walk, record.entryRange!, entryMinute + MIN - 1);
        track.rangeWalked = true;
      }
      if (walk.exit) return;
      if (walk.nextMs < askMinute && walk.nextMs + MIN <= this.now()) {
        const last = Math.min(this.now(), walk.endMs + MIN, askMinute);
        const bars = await this.deps.klines(view.symbol, { startTime: walk.nextMs, limit: Math.min(MAX_BARS, Math.ceil((last - walk.nextMs) / MIN) + 2) });
        const now = this.now();
        const closed = bars.filter((bar, i) => i < bars.length - 1 || now >= bar.t * 1000 + MIN + LONE_CLOSED_MS);
        walkBars(walk, closed.filter((bar) => bar.t * 1000 < askMinute));
        if (walk.exit) return;
        if (ask) return this.byHand(walk, ask);
        const reachedEnd = bars.some((bar) => bar.t * 1000 + MIN > walk.endMs);
        // No candle after the end: only a coin that is gone, never one short answer from Binance.
        const gone = now >= walk.endMs + LONE_CLOSED_MS && (!this.deps.symbols.has(view.symbol) || now >= walk.endMs + HOUR);
        if (reachedEnd || gone) return finishByTime(walk);
      }
    }
    if (ask) this.byHand(walk, ask);
  }

  private byHand(walk: Walk, ask: CloseAsk): void {
    // Every candle before the close must have been looked at; a missing one is waited for.
    if (walk.nextMs < minuteOf(ask.t) && this.now() < ask.t + LONE_CLOSED_MS) return;
    walkRange(walk, ask.range, ask.t);
    finishByHand(walk, ask.t, ask.price);
  }

  /** Settled rates from the entry to `to`; null while a settlement in it may not be published yet. */
  private async funding(track: Track, view: TradeView, to: number): Promise<FundingSample[] | null> {
    if (!hasHour(view.t, to)) return [];
    if (track.funding && track.funding.upTo >= to) return track.funding.rates;
    if (this.now() < Math.floor(to / HOUR) * HOUR + FUNDING_DELAY_MS) return null;
    // Settlements are stamped a few ms after their hour.
    const rates = await this.deps.fundingRates(view.symbol, view.t, to + MIN);
    track.funding = { upTo: to, rates };
    return rates;
  }

  /** The close of the last 1m candle that ended by `ms`; null while it may still be forming. */
  private async lastClose(id: string, ms: number): Promise<number | null> {
    const open = minuteOf(ms + 1) - MIN;
    const bars = await this.deps.klines(id, { startTime: open, limit: 2 });
    const settled = this.now() >= open + MIN + LONE_CLOSED_MS;
    if (bars[0]?.t === open / 1000 && (bars.length > 1 || settled)) return bars[0].c;
    if (!settled) return null;
    // No candle there: the coin was delisted before. Its last one stands.
    const before = await this.deps.klines(id, { endTime: open, limit: 1 });
    return before[0]?.c ?? null;
  }
}
