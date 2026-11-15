import { toOiPeriod, type Candle, type OiPeriod, type OiPoint, type TimeframeId } from '@scalphelper/shared';
import { klineStreamName } from './binanceStream';
import type { Lane } from './budget';
import { forwardFillOi } from './candles';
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
  fetchOiHist(id: string, period: OiPeriod, lane: Lane): Promise<{ tMs: number; oi: number }[]>;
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
  points: { tMs: number; oi: number }[];
  fetchedAt: number;
  refreshing: Promise<void> | null;
}

export const FIRST_LOAD_BARS = 499;
const MAX_BARS = 1500;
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
  private charts = new Set<string>();
  private preload = new Set<string>();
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
   */
  setPinned(charts: Pair[], preload: Pair[]): void {
    this.charts = new Set(charts.map((p) => keyOf(p.symbol, p.interval)));
    const room = Math.max(0, this.hardCap - this.charts.size);
    const accepted: Pair[] = [];
    const seen = new Set<string>();
    for (const p of preload) {
      const key = keyOf(p.symbol, p.interval);
      if (this.charts.has(key) || seen.has(key)) continue;
      if (accepted.length >= room) break;
      seen.add(key);
      accepted.push(p);
    }
    this.preload = seen;
    for (const p of charts) this.ensure(p.symbol, p.interval);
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

  async oiHistory(id: string, tf: TimeframeId, lane: Lane): Promise<Timed<OiPoint[]>> {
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
    if (series && this.isFresh(series, period)) {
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
    return { data: forwardFillOi(times, series.points), cache, upstreamMs: cache === 'miss' ? this.now() - started : 0 };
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
      if (!series || done.has(oiKey) || this.isFresh(series, period) || !this.deps.oiHistRoom('active').ok) continue;
      done.add(oiKey);
      jobs.push(this.refreshOi(entry.symbol, period, 'active'));
    }
    await Promise.all(jobs);
  }

  private isPinned(key: string): boolean {
    return this.charts.has(key) || this.preload.has(key);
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
        const series: OiSeries = { points, fetchedAt: this.now(), refreshing: null };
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
