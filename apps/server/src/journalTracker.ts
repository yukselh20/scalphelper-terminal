import {
  beyondStop,
  beyondTarget,
  checkPart,
  checkStop,
  checkStopMove,
  finishByHand,
  fundingComplete,
  fundingPaid,
  isOpen,
  JOURNAL,
  lastStop,
  minuteOf,
  netPct,
  startWalk,
  stopPctOf,
  tradeResult,
  TRADE_HORIZONS,
  validateTradeInput,
  walkBars,
  walkPart,
  type Candle,
  type FundingSample,
  type MinuteTrade,
  type PartCheck,
  type TradeContext,
  type TradeInput,
  type TradeView,
  type Walk,
} from '@scalphelper/shared';
import { BTC_ID, contextWithout, type JournalContext } from './journalContext';
import type { CloseAsk, JournalEvent, JournalRecord, JournalStore, VoidAsk } from './journalStore';

const MIN = 60_000;
const TICK_MS = 1000;
/** The candles are read this long after each full minute. */
const CHECK_AT_MS = 3000;
/** Missing data is asked for each minute this often, then every `SLOW_RETRY_MS`, for as long as it takes. */
const FAST_TRIES = 10;
const SLOW_RETRY_MS = 10 * MIN;
/** A running trade says that it is waiting from this try on. */
const TELL_AFTER = 3;
/** How long a click waits for the candles before it is answered. */
const ANSWER_MS = 10_000;
const MAX_BARS = 1500;

export interface KlineQuery {
  startTime?: number;
  endTime?: number;
  limit: number;
}

interface Deps {
  store: Pick<JournalStore, 'append' | 'get' | 'all' | 'setWaiting'>;
  context: Pick<JournalContext, 'moment' | 'capture'>;
  /** The live last price. */
  price(id: string): number | null;
  symbols: { has(id: string): boolean; delistedAt(id: string): number | null; fundingHours(id: string): number | null };
  /** 1m candles, alerts lane. */
  klines(id: string, query: KlineQuery): Promise<Candle[]>;
  /** Every trade of one minute, alerts lane; null when Binance does not keep them any more. */
  minuteTrades(id: string, minute: number): Promise<MinuteTrade[] | null>;
  /** Settled funding from startTime on, percent, alerts lane. */
  fundingRates(id: string, startTime: number): Promise<FundingSample[]>;
  log(message: string): void;
  /** Binance's time, never the PC's; null when no price came in lately. */
  now(): number | null;
}

export type JournalAnswer = { status: 200; trade: TradeView } | { status: 400 | 404 | 409 | 500 | 503; error: string };

interface Track {
  walk: Walk;
  /** The entry's minute is in the walk. */
  entryWalked: boolean;
  /** The trades of the minute read last. */
  trades: { minute: number; list: MinuteTrade[] | null } | null;
  /** Read by this run of the app, waiting to be saved. */
  context: TradeContext | null;
  capturing: boolean;
  funding: FundingSample[];
  lock: Promise<unknown>;
  problem: string | null;
  /** Tries in a row without the data that is due, and when the next one is. */
  tries: number;
  nextTry: number;
}

const NO_TIME = { status: 503, error: "Binance's time is not known right now. Try again in a moment." } as const;
const hourMinute = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Follows every logged trade to its end. Exits come from closed 1m candles, read once a minute, so a
 * trade ends the same way whether the app was open or closed. The minutes of the entry and of a close
 * by hand, whose candles also hold prices from outside the trade, are settled from their single
 * trades. Live prices give only the entry and the close by hand. It never sends an order.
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
  }

  /** One look at the live prices of the trades still running: a touch is saved at once. */
  tick(): void {
    const t = this.deps.now();
    // No fresh price either.
    if (t === null) return;
    for (const id of this.tracks.keys()) {
      const { view, touch, closeAsk } = this.deps.store.get(id)!;
      if (view.exit || closeAsk || touch) continue;
      const price = this.deps.price(view.symbol);
      if (price === null) continue;
      const kind = beyondStop(view, price, t) ? 'stop' : beyondTarget(view, price) ? 'target' : null;
      if (!kind) continue;
      try {
        this.deps.store.append({ type: 'touch', tradeId: id, touch: { kind, t } });
      } catch {
        // Logged by the store. It is tried again at the next price; the candles decide anyway.
      }
    }
  }

  /** Everything that is due for every unfinished trade. */
  async check(): Promise<void> {
    const started = this.deps.now();
    if (started === null) return;
    this.checkedMinute = minuteOf(started);
    await Promise.all(
      [...this.tracks.keys()].map(async (id) => {
        const track = this.tracks.get(id)!;
        if (started < track.nextTry) return;
        try {
          await this.settle(id);
          track.problem = null;
        } catch (err) {
          // A candle that is a few seconds late is normal: only what the panel shows is worth a line.
          if (track.problem === message(err) || !this.deps.store.get(id)?.view.waiting) return;
          track.problem = message(err);
          this.deps.log(`Journal: ${this.deps.store.get(id)?.view.symbol} is pending: ${track.problem}`);
        }
      }),
    );
  }

  async log(raw: unknown): Promise<JournalAnswer> {
    const input = validateTradeInput(raw);
    if (!input.ok) return { status: 400, error: input.error };
    const { id, symbol, side, mode, stop, target } = input.value;
    const again = this.savedAs(input.value);
    if (again) return again;
    if (!this.deps.symbols.has(symbol)) return { status: 400, error: `Unknown symbol: ${symbol.slice(0, 40)}` };

    // The entry is this moment, whatever has to be waited for below.
    const live = this.live(symbol);
    if ('error' in live) return live;
    const { t } = live;
    const refused = checkStop(side, live.price, stop, target);
    if (refused) return { status: 400, error: refused };
    const moment = this.deps.context.moment(symbol);

    // One that was closed by hand, is being voided or is past its 24 h has ended, even while its result is pending.
    const holder = () => this.deps.store.all().find((r) => r.view.symbol === symbol && r.view.mode === mode && isOpen(r.view) && !r.closeAsk && !r.voidAsk && t < r.view.t + JOURNAL.holdMs);
    const held = holder();
    // It may have ended while the app was closed, or since the last look at the candles.
    if (held) await this.answerSoon(this.settle(held.view.id));
    const same = this.savedAs(input.value);
    if (same) return same;
    if (holder()) return { status: 409, error: `A ${mode} trade on this coin is still open. Close it first.` };

    const { price: entry, btc: btcEntry } = live;
    try {
      this.deps.store.append({ type: 'open', trade: { ...input.value, t, entry, btcEntry, stopPct: stopPctOf(side, entry, stop) }, fast: moment.fast });
    } catch (err) {
      return { status: 500, error: message(err) };
    }
    const record = this.deps.store.get(id)!;
    const track = this.track(record);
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

  /** The answer when this form was saved before: that trade, or a refusal when the values are not the same any more. */
  private savedAs(input: TradeInput): JournalAnswer | null {
    const saved = this.deps.store.get(input.id)?.view;
    if (!saved) return null;
    const same = (Object.keys(input) as (keyof TradeInput)[]).every((key) => JSON.stringify(input[key]) === JSON.stringify(saved[key]));
    if (same) return { status: 200, trade: saved };
    return { status: 409, error: `This trade was already saved: ${saved.side}, stop ${saved.stop}, target ${saved.target ?? 'none'}. It cannot be changed; close the form.` };
  }

  /** Closes at the live price, unless the stop or target was touched before. */
  async close(id: string): Promise<JournalAnswer> {
    const record = this.deps.store.get(id);
    if (!record) return { status: 404, error: 'No such trade' };
    const { view } = record;
    if (view.void) return { status: 409, error: 'This trade is void' };
    if (view.exit) return { status: 409, error: `This trade is already closed (${view.exit.kind})` };
    if (record.voidAsk) return { status: 409, error: 'A void was asked for this trade and is being checked' };
    const live = this.live(view.symbol);
    if (!record.closeAsk && 'error' in live) return live;
    if (!record.closeAsk && !('error' in live) && live.t < view.t + JOURNAL.holdMs) {
      this.tick();
      const { t } = live;
      const ask: CloseAsk = { t, price: live.price, btc: live.btc };
      try {
        this.deps.store.append({ type: 'closeAsk', tradeId: id, ask });
      } catch (err) {
        return { status: 500, error: message(err) };
      }
    }
    await this.answerSoon(this.settle(id));
    return { status: 200, trade: view };
  }

  /**
   * Tightens the stop of an open trade. The move is saved at once; the stop that was in force before
   * it still decides the rest of this minute, so what the candles say later holds either way.
   */
  async moveStop(id: string, to: unknown): Promise<JournalAnswer> {
    const record = this.deps.store.get(id);
    if (!record) return { status: 404, error: 'No such trade' };
    if (typeof to !== 'number' || !Number.isFinite(to) || to <= 0) return { status: 400, error: 'The stop must be a price above zero' };
    const { view } = record;
    const live = this.live(view.symbol);
    if ('error' in live) return live;
    this.tick();
    if (view.void || record.voidAsk) return { status: 409, error: 'This trade is void, or a void was asked for it' };
    if (view.exit) return { status: 409, error: `This trade is already closed (${view.exit.kind})` };
    if (record.closeAsk) return { status: 409, error: 'This trade was already closed by hand' };
    if (record.touch) return { status: 409, error: `The ${record.touch.kind} was already touched, so the stop cannot be moved` };
    if (live.t >= view.t + JOURNAL.holdMs) return { status: 409, error: 'The 24 h of this trade are over' };
    const refused = checkStopMove(view, live.price, to);
    if (refused) return { status: 400, error: refused };
    try {
      this.deps.store.append({ type: 'stopMove', tradeId: id, move: { t: live.t, from: lastStop(view), to } });
    } catch (err) {
      return { status: 500, error: message(err) };
    }
    // Candles not read yet may hold an end before the click.
    await this.answerSoon(this.settle(id));
    const exit = view.exit as TradeView['exit'];
    if (exit && exit.t < live.t) return { status: 409, error: `The trade had already ended before the click (${exit.kind}), so its stop was not moved` };
    return { status: 200, trade: view };
  }

  async voidTrade(id: string, rawReason: unknown): Promise<JournalAnswer> {
    const record = this.deps.store.get(id);
    if (!record) return { status: 404, error: 'No such trade' };
    const reason = typeof rawReason === 'string' ? rawReason.trim() : '';
    if (reason === '' || reason.length > JOURNAL.noteLength) return { status: 400, error: `Say why it is void, in at most ${JOURNAL.noteLength} characters` };
    const t = this.deps.now();
    if (t === null) return NO_TIME;
    const { view } = record;
    if (view.void) return { status: 409, error: 'This trade is already void' };
    if (view.exit) return { status: 409, error: `This trade is already closed (${view.exit.kind})` };
    if (record.closeAsk) return { status: 409, error: 'This trade was already closed by hand' };
    if (!record.voidAsk) {
      if (t - view.t > JOURNAL.voidWindowMs) return { status: 409, error: 'A trade can be voided only in the first 5 minutes. Close it instead.' };
      this.tick();
      if (record.touch) return { status: 409, error: `The ${record.touch.kind} was already touched, so this trade cannot be voided` };
      try {
        this.deps.store.append({ type: 'voidAsk', tradeId: id, ask: { t, reason } });
      } catch (err) {
        return { status: 500, error: message(err) };
      }
    }
    await this.answerSoon(this.settle(id));
    const { exit, void: granted } = record.view;
    if (exit && !granted) return { status: 409, error: `The trade had already ended before the click (${exit.kind}), so it cannot be voided` };
    return { status: 200, trade: view };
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
    const track: Track = { walk: startWalk(view), entryWalked: false, trades: null, context: null, capturing: false, funding: [], lock: Promise.resolve(), problem: null, tries: 0, nextTry: 0 };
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

  /** Does all that is due for one trade, one run at a time, and notes what it still waits for. */
  private settle(id: string): Promise<void> {
    const track = this.tracks.get(id);
    const record = this.deps.store.get(id);
    if (!track || !record) return Promise.resolve();
    const run = track.lock.then(async () => {
      const before = track.walk.nextMs;
      try {
        await this.work(id, track, record);
        track.tries = 0;
        this.deps.store.setWaiting(id, null);
      } catch (err) {
        track.tries = track.walk.nextMs > before ? 1 : track.tries + 1;
        const now = this.deps.now();
        track.nextTry = now !== null && track.tries >= FAST_TRIES ? now + SLOW_RETRY_MS - CHECK_AT_MS : 0;
        const { view } = record;
        // One late candle of a running trade is nothing to report.
        const due = view.exit !== null || view.closeAskedAt !== null || (view.voidAskedAt !== null && !view.void) || (now !== null && now >= track.walk.endMs);
        if (due || track.tries >= TELL_AFTER) this.deps.store.setWaiting(id, message(err));
        throw err;
      }
    });
    track.lock = run.catch(() => {});
    return run;
  }

  /** Throws while anything that is due cannot be read; what can be settled is settled first. */
  private async work(id: string, track: Track, record: JournalRecord): Promise<void> {
    const { view } = record;
    const append = (event: JournalEvent) => this.deps.store.append(event);
    const missing: unknown[] = [];
    const stage = async (run: () => Promise<void>) => {
      try {
        await run();
      } catch (err) {
        missing.push(err);
      }
    };
    await stage(async () => {
      if (!view.context && !track.capturing) append({ type: 'context', tradeId: id, context: track.context ?? contextWithout(view.fast, 'the app was closed before it was read', this.now()) });
    });
    if (!view.exit) {
      await stage(async () => {
        await this.walkOn(id, track, record);
        if (track.walk.exit) append({ type: 'exit', tradeId: id, exit: track.walk.exit });
      });
    }
    const exit = view.exit as TradeView['exit'];
    if (exit && !view.result) {
      await stage(async () => {
        const fundingPct = await this.funding(track, view, exit.t);
        const btc = exit.kind === 'manual' ? record.closeAsk!.btc : await this.closeAt(BTC_ID, exit.t);
        append({ type: 'result', tradeId: id, result: tradeResult(view, exit.price, btc, fundingPct) });
      });
    }
    for (const { id: horizon, min } of TRADE_HORIZONS) {
      const at = view.t + min * MIN;
      if (view.horizons[horizon]) continue;
      await stage(async () => {
        if (this.now() < at) return;
        // A delisted coin's last price stands from then on.
        const until = Math.min(at, (this.delistedAt(view) ?? Infinity) - 1);
        const fundingPct = await this.funding(track, view, until);
        const price = await this.closeAt(view.symbol, until);
        append({ type: 'horizon', tradeId: id, horizon, result: { price, fundingPct, netPct: netPct(view.side, view.entry, price, fundingPct) } });
      });
    }
    if (this.finished(record)) this.tracks.delete(id);
    if (missing.length > 0) throw missing[0];
  }

  /**
   * Brings the walk up to the last closed candle, or to the manual close. The entry's minute and the
   * closing one lie only partly inside the trade: their trades are read one by one.
   */
  private async walkOn(id: string, track: Track, record: JournalRecord): Promise<void> {
    const { view, closeAsk: ask } = record;
    const { walk } = track;
    const entryMinute = minuteOf(view.t);
    const askMinute = ask ? minuteOf(ask.t) : Infinity;
    // A void still to be decided. One asked in the entry's minute is decided before that minute is saved.
    const voidAsk = view.void ? null : record.voidAsk;
    const voidMinute = voidAsk ? minuteOf(voidAsk.t) : Infinity;
    const voidNotOver = () => new Error('the minute of the void is not over yet');
    const inEntry = () => {
      if (track.entryWalked || !record.entryMinute) return;
      track.entryWalked = true;
      walkPart(walk, record.entryMinute, entryMinute + MIN - 1);
      walk.last = record.entryMinute.close;
    };
    inEntry();
    if (walk.exit) return;

    const now = this.now();
    const first = record.entryMinute ? walk.nextMs : entryMinute;
    const due = Math.min(minuteOf(now), askMinute + MIN);
    if (first >= due) {
      if (ask) throw new Error('the minute of the close is not over yet');
      if (voidAsk && voidMinute >= due) throw voidNotOver();
      return;
    }
    const last = Math.min(now, walk.endMs + MIN, askMinute + MIN);
    const bars = await this.deps.klines(view.symbol, { startTime: first, limit: Math.min(MAX_BARS, Math.ceil((last - first) / MIN) + 2) });
    const delistedAt = this.delistedAt(view);
    // A candle is closed when a later one exists. After a delisting none may follow.
    const closed = delistedAt === null ? bars.slice(0, -1) : bars;
    const candleOf = (minute: number): Candle => {
      const candle = closed.find((bar) => bar.t * 1000 === minute);
      if (!candle) throw new Error(`waiting for 1m candles from Binance (${hourMinute(minute)} UTC is missing)`);
      return candle;
    };
    // Granted only when nothing was touched from the start of its minute up to the click.
    const decideVoid = async (ask: VoidAsk) => {
      const part = await this.part(track, record, candleOf(voidMinute), Math.max(view.t, voidMinute), ask.t);
      if (!part.touch && !part.partial) this.deps.store.append({ type: 'void', tradeId: id });
    };
    if (!record.entryMinute && askMinute > entryMinute) {
      if (voidAsk && voidMinute === entryMinute) await decideVoid(voidAsk);
      const candle = candleOf(entryMinute);
      const part = await this.part(track, record, candle, view.t, entryMinute + MIN - 1);
      this.deps.store.append({ type: 'entryMinute', tradeId: id, minute: { ...part, close: candle.c } });
      inEntry();
      if (walk.exit) return;
    }
    if (voidAsk && voidMinute > entryMinute && walk.nextMs <= voidMinute) {
      walkBars(walk, closed, { delistedAt, beforeMs: voidMinute });
      if (walk.exit) return;
      if (walk.nextMs < voidMinute) candleOf(walk.nextMs);
      if (voidMinute >= due) throw voidNotOver();
      await decideVoid(voidAsk);
    }
    walkBars(walk, closed, { delistedAt, beforeMs: askMinute });
    if (walk.exit) return;
    if (walk.nextMs < Math.min(due, askMinute)) candleOf(walk.nextMs);
    if (!ask) return;
    if (askMinute >= due) throw new Error('the minute of the close is not over yet');
    const candle = candleOf(askMinute);
    const part = await this.part(track, record, candle, Math.max(view.t, askMinute), ask.t);
    // Touched before the click: the trade had ended, and ends exactly as it would have without it.
    if (part.touch && askMinute > entryMinute) {
      walk.partial ||= part.partial;
      walkBars(walk, [candle]);
    }
    walkPart(walk, part, askMinute + MIN - 1);
    finishByHand(walk, ask.t, ask.price);
  }

  /** What the trades of a closed minute say about the part of it from `from` to `to`. */
  private async part(track: Track, record: JournalRecord, candle: Candle, from: number, to: number): Promise<PartCheck> {
    const minute = minuteOf(from);
    if (track.trades?.minute !== minute) {
      const list = await this.deps.minuteTrades(record.view.symbol, minute);
      if (list?.length === 0 && candle.v > 0) throw new Error(`waiting for the trades of ${hourMinute(minute)} UTC from Binance`);
      track.trades = { minute, list };
    }
    return checkPart(record.view, { from, to }, candle, track.trades.list, record.touch);
  }

  /** The delisting that ended this trade's coin, by exchangeInfo; null while it trades. */
  private delistedAt(view: TradeView): number | null {
    const at = this.deps.symbols.delistedAt(view.symbol);
    return at !== null && at > view.t && at <= this.now() ? at : null;
  }

  /** Funding paid from the entry to `to`, percent. Throws while a settlement due in it is not published. */
  private async funding(track: Track, view: TradeView, to: number): Promise<number> {
    const atEntry = view.fast.fundingHours;
    // 8 h: every interval Binance uses settles at those hours too.
    const hours = this.delistedAt(view) !== null ? (atEntry ?? 8) : atEntry === this.deps.symbols.fundingHours(view.symbol) ? atEntry : null;
    const complete = () => fundingComplete(track.funding, view.t, to, hours);
    if (!complete()) {
      // Settlements are stamped a few ms around their hour.
      track.funding = await this.deps.fundingRates(view.symbol, view.t - MIN);
      if (!complete()) throw new Error(hours === null ? "waiting for the next funding settlement: the coin's interval changed or is not known" : 'waiting for a funding settlement to be published');
    }
    return fundingPaid(view.side, track.funding, view.t, to);
  }

  /** The close of the last 1m candle that ended by `ms`. Throws while that very candle is not there or not closed. */
  private async closeAt(id: string, ms: number): Promise<number> {
    const open = minuteOf(ms + 1) - MIN;
    const bars = await this.deps.klines(id, { startTime: open, limit: 2 });
    const delistedAt = this.deps.symbols.delistedAt(id);
    if (bars[0]?.t !== open / 1000 || (bars.length < 2 && (delistedAt === null || delistedAt > this.now()))) {
      throw new Error(`waiting for ${id === BTC_ID ? "BTC's" : 'the'} 1m candle of ${hourMinute(open)} UTC from Binance`);
    }
    return bars[0].c;
  }
}
