import { RATIO_POINT_LAG_MS, type Candle, type RatioPoint } from '@scalphelper/shared';
import { longShare, type KlineCols, type MetricsCols } from './parse';

/** Live holds 499 bars of the divergence timeframe, the last one forming. */
export const DIV_BARS = 499;
/** Live's long/short series: 289 5m points and 168 hourly points. */
export const RATIO_5M = 289;
export const RATIO_1H = 168;
/** A metrics row is used at T only when it is this old: a point counts as available 5 min after its timestamp. */
export const RATIO_LAG_MS = RATIO_POINT_LAG_MS;

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const TF_MS = { '1h': HOUR, '4h': 4 * HOUR } as const;
export type DivTf = keyof typeof TF_MS;

export interface HistoryLoaders {
  klines(binance: string, tf: DivTf, month: string): KlineCols | null;
  m15(binance: string, month: string): KlineCols | null;
  metrics(binance: string, day: string): MetricsCols | null;
}

const monthKey = (ms: number) => new Date(ms).toISOString().slice(0, 7);
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

/** Open time of the last closed bar of `tf` at check time `tMs`. */
export const lastClosedOpen = (tf: DivTf, tMs: number): number => Math.floor(tMs / TF_MS[tf]) * TF_MS[tf] - TF_MS[tf];

/** A small least-recently-used cache. */
class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly size: number) {}
  get(key: string, make: () => V): V {
    if (this.map.has(key)) {
      const v = this.map.get(key)!;
      this.map.delete(key);
      this.map.set(key, v);
      return v;
    }
    const v = make();
    this.map.set(key, v);
    if (this.map.size > this.size) this.map.delete(this.map.keys().next().value!);
    return v;
  }
}

interface Row {
  t: number;
  ratio: number;
  oi: number;
  taker: number;
}

/**
 * Per-coin data as the live scanner would hold it at check time T, with nothing that was not known
 * at T: closed bars of the divergence timeframe plus the forming bar built from closed 15m bars;
 * long/short points at least `RATIO_LAG_MS` old; OI and taker readings for the filters.
 */
export class CoinHistory {
  private readonly months = new Lru<KlineCols | null>(1500);
  private readonly days = new Lru<Row[]>(4000);

  constructor(private readonly loaders: HistoryLoaders) {}

  private bars(binance: string, tf: DivTf | '15m', month: string): KlineCols | null {
    return this.months.get(`${binance}|${tf}|${month}`, () => (tf === '15m' ? this.loaders.m15(binance, month) : this.loaders.klines(binance, tf, month)));
  }

  candlesAt(binance: string, tf: DivTf, tMs: number): Candle[] | null {
    const tfMs = TF_MS[tf];
    const formingOpen = Math.floor(tMs / tfMs) * tfMs;
    const closed: Candle[] = [];
    for (let m = monthKey(formingOpen - DIV_BARS * tfMs); m <= monthKey(formingOpen); m = monthKey(Date.parse(`${m}-01T00:00:00Z`) + 32 * DAY)) {
      const k = this.bars(binance, tf, m);
      if (!k) continue;
      for (let i = 0; i < k.openMs.length; i++) {
        if (k.openMs[i]! + tfMs > tMs) break;
        closed.push({ t: k.openMs[i]! / 1000, o: k.o[i]!, h: k.h[i]!, l: k.l[i]!, c: k.c[i]!, v: k.v[i]! });
      }
    }
    const m15 = [monthKey(formingOpen), monthKey(tMs - 1)].filter((m, i, a) => a.indexOf(m) === i).map((m) => this.bars(binance, '15m', m));
    let forming: Candle | null = null;
    for (const k of m15) {
      if (!k) continue;
      for (let i = 0; i < k.openMs.length; i++) {
        const t = k.openMs[i]!;
        if (t < formingOpen || t >= tMs) continue;
        if (!forming) forming = { t: formingOpen / 1000, o: k.o[i]!, h: k.h[i]!, l: k.l[i]!, c: k.c[i]!, v: k.v[i]! };
        else {
          forming.h = Math.max(forming.h, k.h[i]!);
          forming.l = Math.min(forming.l, k.l[i]!);
          forming.c = k.c[i]!;
          forming.v += k.v[i]!;
        }
      }
    }
    if (closed.length === 0 && !forming) return null;
    if (!forming) {
      const prev = closed.at(-1)!.c;
      forming = { t: formingOpen / 1000, o: prev, h: prev, l: prev, c: prev, v: 0 };
    }
    return [...closed.slice(-(DIV_BARS - 1)), forming];
  }

  /** Metrics rows with `fromMs < t ≤ toMs`, in time order. */
  private rows(binance: string, fromMs: number, toMs: number): Row[] {
    const out: Row[] = [];
    for (let d = Math.floor(fromMs / DAY) * DAY; d <= toMs; d += DAY) {
      const day = dayKey(d);
      const rows = this.days.get(`${binance}|${day}`, () => {
        const m = this.loaders.metrics(binance, day);
        return m ? Array.from(m.tMs, (t, i) => ({ t, ratio: m.accRatio[i]!, oi: m.oi[i]!, taker: m.taker[i]! })) : [];
      });
      for (const r of rows) if (r.t > fromMs && r.t <= toMs) out.push(r);
    }
    return out;
  }

  /** The 5m and hourly long/short series live would hold: time windows of 289 × 5 min and 168 h ending at T − lag. */
  ratiosAt(binance: string, tMs: number): { p5m: RatioPoint[]; p1h: RatioPoint[] } {
    const end = tMs - RATIO_LAG_MS;
    const point = (r: Row): RatioPoint => {
      const long = longShare(r.ratio);
      return { t: r.t, long, short: round4(1 - long) };
    };
    const valid = this.rows(binance, end - RATIO_1H * HOUR, end).filter((r) => Number.isFinite(r.ratio));
    const p5m = valid.filter((r) => r.t > end - RATIO_5M * 5 * MIN).map(point);
    const p1h = valid.filter((r) => r.t % HOUR === 0).map(point);
    return { p5m, p1h };
  }

  /** Newest 5m and hourly point times at T (memo keys for the crowd condition). */
  newestRatioT(binance: string, tMs: number): { t5m: number | null; t1h: number | null } {
    const { p5m, p1h } = this.ratiosAt(binance, tMs);
    return { t5m: p5m.at(-1)?.t ?? null, t1h: p1h.at(-1)?.t ?? null };
  }

  /** OI (contracts) now and 24h ago, and the mean taker buy/sell ratio of the last 12 rows. */
  metricsAt(binance: string, tMs: number): { oiNow: number | null; oi24hAgo: number | null; takerMean1h: number | null } {
    const end = tMs - RATIO_LAG_MS;
    const rows = this.rows(binance, end - DAY - HOUR, end);
    const newestOi = (until: number) => {
      for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.t <= until && Number.isFinite(rows[i]!.oi)) return rows[i]!.oi;
      return null;
    };
    const takers = rows.slice(-12).map((r) => r.taker).filter(Number.isFinite);
    return {
      oiNow: newestOi(end),
      oi24hAgo: newestOi(end - DAY),
      takerMean1h: takers.length ? takers.reduce((a, b) => a + b, 0) / takers.length : null,
    };
  }
}
