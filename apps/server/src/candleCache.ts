import { timeframeMs, toOiPeriod, type Candle, type OiPeriod, type OiPoint, type TimeframeId } from '@scalphelper/shared';
import { klineStreamName } from './binanceStream';
import type { Lane } from './budget';
import { OI_HIST_PAGE, forwardFillOi, oiAtClose } from './candles';
import type { KlineUpdate } from './feeds';

export interface Pair {
  symbol: string;
  interval: TimeframeId;
}

/** `cache` says where the answer came from; `upstreamMs` is the time spent waiting for Binance. */
export interface Timed<T> {
  data: T;
  cache: 'hit' | 'miss' | 'stale';
  upstreamMs: number;
}

/** No OI history is cached for the pair and Binance's OI-history limit leaves no room to fetch it now. */
export class OiLimitError extends Error {
  constructor(readonly retryInMs: number) {
    super('OI history waiting for Binance limit');
    this.name = 'OiLimitError';
  }
}

interface Deps {
  fetchCandles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Candle[]>;
  /** The newest page of OI history, or with `endTimeMs` the newest page at or before that time. */
  fetchOiHist(id: string, period: OiPeriod, lane: Lane, endTimeMs?: number): Promise<{ tMs: number; oi: number }[]>;
  oiHistRoom(lane: Lane): { ok: boolean; retryInMs: number };
  stream: {
    setKlineStreams(streams: Iterable<string>): void;
    onKline(cb: (update: KlineUpdate) => void): void;
    onReconnect(cb: () => void): void;
  };
  now?: () => number;
  /** Live entries kept when nothing pins more. */
  maxLive?: number;
  /** Live entries allowed in total; preload pairs beyond it are refused. */
  hardCap?: number;
  log?: (message: string) => void;
}

interface Entry {
  key: string;
  symbol: string;
  interval: TimeframeId;
  candles: Candle[];
  /** Bars asked of Binance for the history held (Binance may have returned fewer). 0 = nothing loaded. */
  limit: number;
  /** The stream reconnected since the history was loaded: bars may be missing. */
  needsRefill: boolean;
  loading: { limit: number; lane: Lane; promise: Promise<void> } | null;
  /** Stream bars received while a history request is in flight, newest state per bar time. */
  pending: Map<number, Candle>;
  lastUsed: number;
}

interface OiSeries {
  /** Oldest first: the newest page, and older pages fetched for deepened panes in front of it. */
  points: { tMs: number; oi: number }[];
  fetchedAt: number;
  refreshing: Promise<void> | null;
  /** Binance has no points older than the first one held. */
  exhausted: boolean;
}

export const FIRST_LOAD_BARS = 499;
const MAX_BARS = 1500;
/** OI points kept per series: a 1,500-bar pane needs at most 1,500, and refreshes add newer ones. */
const MAX_OI_POINTS = MAX_BARS + OI_HIST_PAGE;
/** Older OI pages fetched for one read, enough for a 1,500-bar pane on a timeframe as long as its OI period. */
const MAX_OLDER_PAGES = Math.ceil(MAX_BARS / OI_HIST_PAGE) - 1;
const OI_PERIOD_MS: Record<OiPeriod, number> = {
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
  '1d': 86_400_000,
};

/** An active request does not wait behind a background one: it fetches in its own lane. */
const outranks = (lane: Lane, running: Lane) => lane === 'active' && running !== 'active';

const keyOf = (symbol: string, interval: TimeframeId) => `${symbol}|${interval}`;
const oiKeyOf = (symbol: string, period: OiPeriod) => `${symbol}|${period}`;

function mergeBar(candles: Candle[], bar: Candle): void {
  const last = candles[candles.length - 1];
  if (!last || bar.t > last.t) candles.push(bar);
  else if (bar.t === last.t) candles[candles.length - 1] = bar;
}

/**
 * Candles and OI history held in memory so that a coin switch does not have to wait for Binance.
 * An entry exists only while its kline stream is subscribed, and the stream keeps it exact, so
 * there is no such thing as an out-of-date entry: it is either live or gone.
 */
export class CandleCache {
  private readonly entries = new Map<string, Entry>();
  private readonly oi = new Map<string, OiSeries>();
  private readonly oiLoading = new Map<string, { lane: Lane; promise: Promise<OiSeries> }>();
  private readonly oiPaging = new Map<string, Promise<boolean>>();
  private charts = new Set<string>();
  private preload = new Set<string>();
  /** Chart symbols that only reference panels show. */
  private reference = new Set<string>();
  /** Pairs the alert checks keep live, by owner; pinned like chart pairs, after them under the hard cap. */
  private readonly extraOwners = new Map<string, Pair[]>();
  private extra = new Set<string>();
  private lastPins: { charts: Pair[]; preload: Pair[]; reference: string[] } = { charts: [], preload: [], reference: [] };
  private readonly now: () => number;
  private readonly maxLive: number;
  private readonly hardCap: number;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
    this.maxLive = deps.maxLive ?? 240;
    this.hardCap = deps.hardCap ?? 480;
    deps.stream.onKline((update) => this.onKline(update));
    deps.stream.onReconnect(() => this.onReconnect());
  }

  /** Starts the timer that keeps the OI history of mounted charts current. */
  start(intervalMs = 10_000): void {
    this.timer = setInterval(() => void this.refreshCharts(), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  liveCount(): number {
    return this.entries.size;
  }

  /**
   * The union of what every client shows (`charts`) and wants kept warm (`preload`, most important
   * first). Pinned entries are never dropped. New preload pairs are fetched in the background.
   * `reference`: chart symbols only reference panels show, whose OI refreshes in that lane.
   */
  setPinned(charts: Pair[], preload: Pair[], reference: string[] = []): void {
    this.lastPins = { charts, preload, reference };
    this.applyPins();
  }

  /**
   * Pairs an alert check keeps live (the setup short list, the tab coins), replacing that owner's
   * earlier ones. Pinned like chart pairs and merged with the last `setPinned`; the hard cap counts
   * the windows' chart pairs first, then these, then preload pairs. Not fetched here: the owner reads them.
   */
  setExtraPins(owner: 'setup' | 'tabs', pairs: Pair[]): void {
    if (pairs.length === 0) this.extraOwners.delete(owner);
    else this.extraOwners.set(owner, pairs);
    this.applyPins();
  }

  private applyPins(): void {
    const { charts, preload, reference } = this.lastPins;
    this.charts = new Set(charts.map((p) => keyOf(p.symbol, p.interval)));
    this.reference = new Set(reference);
    const extras: Pair[] = [];
    const extra = new Set<string>();
    for (const p of [...this.extraOwners.values()].flat()) {
      const key = keyOf(p.symbol, p.interval);
      if (this.charts.has(key) || extra.has(key)) continue;
      if (this.charts.size + extra.size >= this.hardCap) break;
      extra.add(key);
      extras.push(p);
    }
    this.extra = extra;
    const room = Math.max(0, this.hardCap - this.charts.size - this.extra.size);
    const accepted: Pair[] = [];
    const seen = new Set<string>();
    for (const p of preload) {
      const key = keyOf(p.symbol, p.interval);
      if (this.charts.has(key) || this.extra.has(key) || seen.has(key)) continue;
      if (accepted.length >= room) break;
      seen.add(key);
      accepted.push(p);
    }
    this.preload = seen;
    for (const p of charts) this.ensure(p.symbol, p.interval);
    for (const p of extras) this.ensure(p.symbol, p.interval);
    for (const p of accepted) {
      const fresh = !this.entries.has(keyOf(p.symbol, p.interval));
      const entry = this.ensure(p.symbol, p.interval);
      if (fresh || (entry.limit === 0 && !entry.loading)) this.warm(entry);
    }
    this.evict();
    this.syncStreams();
  }

  async candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Timed<Candle[]>> {
    const entry = this.ensure(id, tf);
    this.evict(entry);
    this.syncStreams();
    entry.lastUsed = this.now();
    if (entry.limit >= limit && !entry.needsRefill) return { data: entry.candles.slice(-limit), cache: 'hit', upstreamMs: 0 };
    const started = this.now();
    await this.load(entry, limit, lane);
    return { data: entry.candles.slice(-limit), cache: 'miss', upstreamMs: this.now() - started };
  }

  /**
   * OI history on the pair's candle times. `afterDeepen`: the read that follows a deepening, which
   * waits for older OI pages. Any other read (a coin switch) answers with what is held and fetches
   * missing older pages in the background.
   */
  async oiHistory(id: string, tf: TimeframeId, lane: Lane, options: { afterDeepen?: boolean; raw?: boolean } = {}): Promise<Timed<OiPoint[]>> {
    const started = this.now();
    let entry = this.entries.get(keyOf(id, tf));
    let waited = false;
    if (!entry || entry.limit === 0 || entry.needsRefill) {
      await this.candles(id, tf, FIRST_LOAD_BARS, lane);
      entry = this.entries.get(keyOf(id, tf));
      waited = true;
    }
    const times = (entry?.candles ?? []).map((c) => c.t);
    const period = toOiPeriod(tf);
    const key = oiKeyOf(id, period);
    let series = this.oi.get(key);
    let cache: Timed<OiPoint[]>['cache'];
    if (series && this.isFresh(series, period) && !(options.raw && this.lacksLatestClose(series, period))) {
      cache = waited ? 'miss' : 'hit';
    } else if (series) {
      cache = 'stale';
      if (this.deps.oiHistRoom(lane).ok) void this.refreshOi(id, period, lane);
    } else {
      const room = this.deps.oiHistRoom(lane);
      if (!room.ok && !this.oiLoading.has(key)) throw new OiLimitError(room.retryInMs);
      series = await this.loadOi(id, period, lane);
      cache = 'miss';
    }
    // A deepened pane goes back further than one page of OI history; older pages fill the rest.
    const paging = this.pageBackOi(id, period);
    if (options.afterDeepen && (await paging)) {
      series = this.oi.get(key) ?? series;
      if (cache === 'hit') cache = 'miss';
    }
    const data = options.raw ? oiAtClose(times, timeframeMs(tf) / 1000, series.points) : forwardFillOi(times, series.points);
    return { data, cache, upstreamMs: cache === 'miss' ? this.now() - started : 0 };
  }

  /** The series was fetched in this period but before Binance published the point of the last close. */
  private lacksLatestClose(series: OiSeries, period: OiPeriod): boolean {
    const size = OI_PERIOD_MS[period];
    const last = series.points[series.points.length - 1];
    return !last || last.tMs < Math.floor(this.now() / size) * size;
  }

  /**
   * Fetches older OI pages, on the backfill lane, until the series reaches back to the oldest bar
   * of any live entry that uses it. Stops at the backfill lane's ceiling, at a failure and where
   * Binance has no older history; whatever is missing then stays missing until the next read.
   * Resolves true when it fetched anything. Concurrent readers share one run.
   */
  private pageBackOi(id: string, period: OiPeriod): Promise<boolean> {
    const key = oiKeyOf(id, period);
    const running = this.oiPaging.get(key);
    if (running) return running;
    if (!this.needsOlderOi(id, period)) return Promise.resolve(false);
    const run = (async () => {
      let fetched = false;
      for (let page = 0; page < MAX_OLDER_PAGES && this.needsOlderOi(id, period); page++) {
        if (!this.deps.oiHistRoom('backfill').ok) break;
        const oldest = this.oi.get(key)!.points[0]!.tMs;
        let points: { tMs: number; oi: number }[];
        try {
          points = await this.deps.fetchOiHist(id, period, 'backfill', oldest - 1);
        } catch {
          break;
        }
        fetched = true;
        const series = this.oi.get(key);
        if (!series) break;
        const first = series.points[0]?.tMs ?? Infinity;
        const older = points.filter((p) => p.tMs < first).sort((a, b) => a.tMs - b.tMs);
        series.points = [...older, ...series.points].slice(-MAX_OI_POINTS);
        if (points.length < OI_HIST_PAGE || older.length === 0) series.exhausted = true;
      }
      return fetched;
    })()
      // Often nobody awaits this run: it must never reject.
      .catch(() => false)
      .finally(() => this.oiPaging.delete(key));
    this.oiPaging.set(key, run);
    return run;
  }

  /** True when a live entry using this series has a closed bar older than the series' first point. */
  private needsOlderOi(id: string, period: OiPeriod): boolean {
    const series = this.oi.get(oiKeyOf(id, period));
    const first = series?.points[0];
    if (!series || !first || series.exhausted) return false;
    for (const entry of this.entries.values()) {
      if (entry.symbol !== id || toOiPeriod(entry.interval) !== period) continue;
      // A bar gets the newest point at its close, which is the next bar's open.
      const close = entry.candles[1]?.t;
      if (close !== undefined && close * 1000 < first.tMs) return true;
    }
    return false;
  }

  /** Refetches OI series of mounted charts that passed a period boundary. Called on a timer. */
  async refreshCharts(): Promise<void> {
    const jobs: Promise<void>[] = [];
    const done = new Set<string>();
    for (const key of this.charts) {
      const entry = this.entries.get(key);
      if (!entry) continue;
      const period = toOiPeriod(entry.interval);
      const oiKey = oiKeyOf(entry.symbol, period);
      const series = this.oi.get(oiKey);
      const lane: Lane = this.reference.has(entry.symbol) ? 'reference' : 'active';
      if (!series || done.has(oiKey) || this.isFresh(series, period) || !this.deps.oiHistRoom(lane).ok) continue;
      done.add(oiKey);
      jobs.push(this.refreshOi(entry.symbol, period, lane));
    }
    await Promise.all(jobs);
  }

  private isPinned(key: string): boolean {
    return this.charts.has(key) || this.extra.has(key) || this.preload.has(key);
  }

  private ensure(symbol: string, interval: TimeframeId): Entry {
    const key = keyOf(symbol, interval);
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { key, symbol, interval, candles: [], limit: 0, needsRefill: false, loading: null, pending: new Map(), lastUsed: this.now() };
      this.entries.set(key, entry);
    }
    return entry;
  }

  /** Drops least-recently-used unpinned entries beyond the limit. `keep` is spared while others can go. */
  private evict(keep?: Entry): void {
    if (this.entries.size <= this.maxLive) return;
    const candidates = [...this.entries.values()].filter((e) => !this.isPinned(e.key) && e !== keep).sort((a, b) => a.lastUsed - b.lastUsed);
    if (keep && !this.isPinned(keep.key)) candidates.push(keep);
    for (const entry of candidates) {
      if (this.entries.size <= this.maxLive) break;
      this.drop(entry);
    }
  }

  private drop(entry: Entry): void {
    this.entries.delete(entry.key);
    const period = toOiPeriod(entry.interval);
    const stillUsed = [...this.entries.values()].some((e) => e.symbol === entry.symbol && toOiPeriod(e.interval) === period);
    if (!stillUsed) this.oi.delete(oiKeyOf(entry.symbol, period));
  }

  private syncStreams(): void {
    this.deps.stream.setKlineStreams([...this.entries.values()].map((e) => klineStreamName(e.symbol, e.interval)));
  }

  /**
   * Loads (or deepens, or refills) an entry's history. Concurrent callers share one request, except
   * that an active request does not join a background one: it fetches again in its own lane, and
   * the background answer is then dropped unless it is still needed.
   */
  private load(entry: Entry, limit: number, lane: Lane): Promise<void> {
    if (entry.loading && entry.loading.limit >= limit && !outranks(lane, entry.loading.lane)) return entry.loading.promise;
    const want = Math.min(MAX_BARS, Math.max(limit, entry.limit, entry.loading?.limit ?? 0));
    // Bars from the stream keep arriving while Binance answers; they are newer than the answer.
    if (!entry.loading) entry.pending = new Map();
    const lead = (): Promise<void> | null => (entry.loading && entry.loading.promise !== promise ? entry.loading.promise : null);
    const promise: Promise<void> = this.deps
      .fetchCandles(entry.symbol, entry.interval, want, lane)
      .then((history) => {
        // Overtaken by a later request: callers that joined this one wait for that one instead.
        const later = lead();
        if (later) return later;
        if (entry.loading?.promise !== promise && entry.limit >= want && !entry.needsRefill) return;
        const candles = [...history];
        // An entry that was already live may hold bars newer than the answer, too.
        for (const bar of entry.candles) if (candles.length === 0 || bar.t >= candles[candles.length - 1]!.t) mergeBar(candles, bar);
        for (const bar of [...entry.pending.values()].sort((a, b) => a.t - b.t)) mergeBar(candles, bar);
        entry.candles = candles;
        entry.limit = Math.max(entry.limit, want);
        entry.needsRefill = false;
      })
      .catch((err: unknown) => {
        const later = lead();
        if (later) return later;
        // Nothing half-loaded is kept. An unpinned entry that never loaded goes away with its stream.
        if (entry.limit === 0 && !this.isPinned(entry.key) && this.entries.get(entry.key) === entry) {
          this.drop(entry);
          this.syncStreams();
        }
        throw err;
      })
      .finally(() => {
        if (entry.loading?.promise === promise) entry.loading = null;
      });
    entry.loading = { limit: want, lane, promise };
    return promise;
  }

  private warm(entry: Entry): void {
    this.load(entry, FIRST_LOAD_BARS, 'preload').catch(() => {
      // Silent: the coin loads normally when it is stepped to.
    });
    const period = toOiPeriod(entry.interval);
    const key = oiKeyOf(entry.symbol, period);
    if (!this.oi.has(key) && !this.oiLoading.has(key) && this.deps.oiHistRoom('preload').ok) {
      this.loadOi(entry.symbol, period, 'preload').catch(() => {});
    }
  }

  private isFresh(series: OiSeries, period: OiPeriod): boolean {
    const size = OI_PERIOD_MS[period];
    return Math.floor(this.now() / size) === Math.floor(series.fetchedAt / size);
  }

  /** Concurrent callers share one request; an active one with room of its own does not wait behind a background one. */
  private loadOi(id: string, period: OiPeriod, lane: Lane): Promise<OiSeries> {
    const key = oiKeyOf(id, period);
    const running = this.oiLoading.get(key);
    if (running && !(outranks(lane, running.lane) && this.deps.oiHistRoom(lane).ok)) return running.promise;
    const promise: Promise<OiSeries> = this.deps
      .fetchOiHist(id, period, lane)
      .then((points) => {
        const series: OiSeries = { points, fetchedAt: this.now(), refreshing: null, exhausted: points.length < OI_HIST_PAGE };
        // A refresh brings the newest page again; older pages fetched before are kept.
        const previous = this.oi.get(key);
        const first = points[0]?.tMs;
        if (previous && first !== undefined && previous.points.length > 0 && previous.points[0]!.tMs < first) {
          series.points = [...previous.points.filter((p) => p.tMs < first), ...points].slice(-MAX_OI_POINTS);
          series.exhausted = previous.exhausted;
        }
        // An overtaken request's answer is kept only if the later one has not landed first.
        const current = this.oiLoading.get(key)?.promise === promise || !this.oi.has(key);
        // Only keep it while some entry of that coin is live; otherwise nothing would ever drop it.
        if (current && [...this.entries.values()].some((e) => e.symbol === id && toOiPeriod(e.interval) === period)) this.oi.set(key, series);
        return series;
      })
      .finally(() => {
        if (this.oiLoading.get(key)?.promise === promise) this.oiLoading.delete(key);
      });
    this.oiLoading.set(key, { lane, promise });
    return promise;
  }

  private refreshOi(id: string, period: OiPeriod, lane: Lane): Promise<void> {
    const series = this.oi.get(oiKeyOf(id, period));
    if (series?.refreshing) return series.refreshing;
    const job = this.loadOi(id, period, lane).then(
      () => {},
      () => {
        // The stale series stays; the next read or timer tick tries again.
        if (series) series.refreshing = null;
      },
    );
    if (series) series.refreshing = job;
    return job;
  }

  private onKline(update: KlineUpdate): void {
    const entry = this.entries.get(keyOf(update.symbolId, update.interval));
    if (!entry) return;
    if (entry.loading) entry.pending.set(update.bar.t, update.bar);
    if (entry.limit > 0) {
      mergeBar(entry.candles, update.bar);
      if (entry.candles.length > MAX_BARS) entry.candles.splice(0, entry.candles.length - MAX_BARS);
    }
  }

  private onReconnect(): void {
    for (const entry of this.entries.values()) {
      if (entry.limit === 0) continue;
      entry.needsRefill = true;
      if (this.isPinned(entry.key)) this.load(entry, entry.limit, 'preload').catch(() => {});
    }
  }
}
