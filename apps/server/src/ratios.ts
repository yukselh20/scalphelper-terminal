import { ratioKey, toBinanceSymbol, type RatioKind, type RatioPeriod, type RatioPoint } from '@scalphelper/shared';
import type { Lane, RunOptions } from './budget';
import { OiLimitError, type Timed } from './candleCache';

/** Binance's positioning endpoints. All of them count against the `oiHist` request limit. */
export const RATIO_PATHS: Record<RatioKind, string> = {
  longShort: '/futures/data/globalLongShortAccountRatio',
  topTraders: '/futures/data/topLongShortPositionRatio',
  exposure: '/futures/data/takerlongshortRatio',
};

/** 5m: 24 hours, for the bars and the Exposure row. 1h: 7 days, for the percentile thresholds. */
export const RATIO_LIMITS: Record<RatioPeriod, number> = { '5m': 289, '1h': 168 };
const PERIOD_MS: Record<RatioPeriod, number> = { '5m': 300_000, '1h': 3_600_000 };
/** Binance publishes a point a little after its period ends. */
const PUBLISH_DELAY_MS = 20_000;
/** Coins kept: the Market Overview's, a full setup short list and the tab coins. */
const MAX_COINS = 100;

/**
 * Binance rows as points, sorted by time; rows that are not numbers are dropped. Share kinds read
 * `longAccount` / `shortAccount`; taker volume reads `buyVol` / `sellVol` as long-side / short-side.
 */
export function parseRatio(kind: RatioKind, raw: unknown): RatioPoint[] {
  if (!Array.isArray(raw)) return [];
  const [longField, shortField] = kind === 'exposure' ? ['buyVol', 'sellVol'] : ['longAccount', 'shortAccount'];
  const out: RatioPoint[] = [];
  for (const row of raw) {
    const t = Number(row?.timestamp);
    const long = Number(row?.[longField]);
    const short = Number(row?.[shortField]);
    if (Number.isFinite(t) && Number.isFinite(long) && Number.isFinite(short)) out.push({ t, long, short });
  }
  return out.sort((a, b) => a.t - b.t);
}

interface Entry {
  points: RatioPoint[];
  validUntil: number;
}

interface Deps {
  get(path: string, params: Record<string, string | number>, lane: Lane, options?: RunOptions): Promise<unknown>;
  room(lane: Lane): { ok: boolean; retryInMs: number };
  now?: () => number;
}

/**
 * Ratio series per coin, kind and period, cached until the next point is due. A 1h series that has
 * expired is topped up with the points it lacks instead of being asked whole.
 */
export class RatioService {
  /** Coin → series key → entry; Map order is the use order (least recent first). */
  private readonly coins = new Map<string, Map<string, Entry>>();
  private readonly inflight = new Map<string, Promise<Timed<RatioPoint[]>>>();
  private readonly now: () => number;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  /** `options.wanted`: asked when the request's turn comes in its lane; false drops it (see Budget.run). */
  series(id: string, kind: RatioKind, period: RatioPeriod, lane: Lane, options?: RunOptions): Promise<Timed<RatioPoint[]>> {
    const entries = this.touch(id);
    const key = ratioKey(kind, period);
    const held = entries.get(key);
    if (held && this.now() < held.validUntil) return Promise.resolve({ data: held.points, cache: 'hit', upstreamMs: 0 });
    const flightKey = `${id}|${key}`;
    const running = this.inflight.get(flightKey);
    if (running) return running;
    const room = this.deps.room(lane);
    if (!room.ok) {
      if (held) return Promise.resolve({ data: held.points, cache: 'stale', upstreamMs: 0 });
      return Promise.reject(new OiLimitError(room.retryInMs));
    }
    const promise = this.fetch(id, kind, period, lane, held, options).finally(() => this.inflight.delete(flightKey));
    this.inflight.set(flightKey, promise);
    return promise;
  }

  private touch(id: string): Map<string, Entry> {
    let entries = this.coins.get(id);
    if (entries) this.coins.delete(id);
    else entries = new Map();
    this.coins.set(id, entries);
    while (this.coins.size > MAX_COINS) this.coins.delete(this.coins.keys().next().value!);
    return entries;
  }

  private async fetch(id: string, kind: RatioKind, period: RatioPeriod, lane: Lane, held: Entry | undefined, options?: RunOptions): Promise<Timed<RatioPoint[]>> {
    const startedAt = this.now();
    const periodMs = PERIOD_MS[period];
    const max = RATIO_LIMITS[period];
    const topUp = period === '1h' && held !== undefined && held.points.length > 0;
    const limit = topUp ? Math.max(1, Math.min(max, Math.floor((startedAt - held.points.at(-1)!.t) / periodMs) + 1)) : max;
    let fresh: RatioPoint[];
    try {
      fresh = parseRatio(kind, await this.deps.get(RATIO_PATHS[kind], { symbol: toBinanceSymbol(id), period, limit }, lane, options));
    } catch (err) {
      if (topUp) return { data: held.points, cache: 'stale', upstreamMs: this.now() - startedAt };
      throw err;
    }
    let points = fresh;
    if (topUp) {
      const byT = new Map(held.points.map((p) => [p.t, p]));
      for (const p of fresh) byT.set(p.t, p);
      points = [...byT.values()].sort((a, b) => a.t - b.t).slice(-max);
    }
    // Valid until the next point is due: 20 s after the next boundary, or after this one when the
    // call started before this boundary's point was published.
    const boundary = Math.floor(startedAt / periodMs) * periodMs;
    const validUntil = boundary + (startedAt - boundary < PUBLISH_DELAY_MS ? 0 : periodMs) + PUBLISH_DELAY_MS;
    const entry: Entry = { points, validUntil };
    // The coin may have been evicted while the request ran; keep the answer only if it is still held.
    this.coins.get(id)?.set(ratioKey(kind, period), entry);
    return { data: points, cache: 'miss', upstreamMs: this.now() - startedAt };
  }
}
