import type { SymbolInfo, WatchRow } from '@scalphelper/shared';
import type { KlineCols } from './parse';
import type { UniverseSymbol } from './universe';

/** A check every 15 minutes, on the UTC boundaries. */
export const CHECK_MS = 900_000;
const BAR_MS = 900_000;
const DAY_MS = 86_400_000;
/** A symbol whose last bar closed more than this before the check is out of the market (halted or delisted). */
const QUIET_MS = 3_600_000;

/** What the live watchlist would show at check time `tMs`, rebuilt from closed 15m bars. */
export interface Snapshot {
  tMs: number;
  /** Symbols trading at `tMs` with `price`, `chgPct` (percent) and `volUsd`; other fields null. */
  rows: WatchRow[];
  symbols: SymbolInfo[];
  /** Open of today's (UTC) first bar, as the 1D candle's open. */
  dayOpen(id: string): number | null;
  price(id: string): number | null;
}

interface Series {
  sym: UniverseSymbol;
  openMs: Float64Array;
  o: Float64Array;
  c: Float64Array;
  /** qvSum[k] = sum of qv of bars 0..k-1. */
  qvSum: Float64Array;
  /** Bars 0..i-1 opened at or before T − 15m (closed by T). */
  i: number;
  /** First bar opened at or after T − 24h. */
  j: number;
}

const monthKey = (ms: number) => new Date(ms).toISOString().slice(0, 7);
const monthStart = (month: string) => Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1);
const prevMonth = (month: string) => monthKey(monthStart(month) - 1);

function lowerBound(a: Float64Array, value: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const info = (s: UniverseSymbol): SymbolInfo => ({
  id: s.id,
  exchange: 'binance',
  base: s.binance.replace(/USDT$/, ''),
  quote: 'USDT',
  priceDecimals: 6,
  qtyDecimals: 0,
  fundingIntervalHours: 8,
  kind: s.kind,
});

/**
 * Market snapshots at every 15-minute check, from each symbol's 15m klines. Holds one month and the
 * last day of the month before per symbol. Price = close of the last closed bar; 24h % against the
 * open of the first bar opened in the last 24h (so a new or relisted coin is measured from its
 * first bar back, as the live ticker does); 24h volume = quote volume of the bars opened in the last
 * 24h. A symbol whose last bar closed more than an hour before the check is left out.
 */
export class MarketTimeline {
  constructor(
    private readonly universe: UniverseSymbol[],
    private readonly load15m: (binance: string, month: string) => KlineCols | null,
  ) {}

  private loadMonth(month: string): Series[] {
    const from = monthStart(month) - DAY_MS - BAR_MS;
    const out: Series[] = [];
    for (const sym of this.universe) {
      const parts = [this.load15m(sym.binance, prevMonth(month)), this.load15m(sym.binance, month)].filter((p): p is KlineCols => p !== null);
      const keep: number[][] = [[], [], []];
      for (const p of parts) {
        for (let k = 0; k < p.openMs.length; k++) {
          if (p.openMs[k]! < from) continue;
          keep[0]!.push(p.openMs[k]!);
          keep[1]!.push(p.o[k]!);
          keep[2]!.push(p.c[k]!);
        }
      }
      if (keep[0]!.length === 0) continue;
      const qv = parts.flatMap((p) => Array.from(p.openMs, (t, k) => (t < from ? null : p.qv[k]!)).filter((v): v is number => v !== null));
      const qvSum = new Float64Array(qv.length + 1);
      qv.forEach((v, k) => (qvSum[k + 1] = qvSum[k]! + (Number.isFinite(v) ? v : 0)));
      out.push({ sym, openMs: Float64Array.from(keep[0]!), o: Float64Array.from(keep[1]!), c: Float64Array.from(keep[2]!), qvSum, i: 0, j: 0 });
    }
    return out;
  }

  *snapshots(fromMs: number, toMs: number): Generator<Snapshot> {
    let month = '';
    let series: Series[] = [];
    for (let t = Math.ceil(fromMs / CHECK_MS) * CHECK_MS; t <= toMs; t += CHECK_MS) {
      const m = monthKey(t);
      if (m !== month) {
        month = m;
        series = this.loadMonth(m);
      }
      yield this.snapshotAt(series, t);
    }
  }

  private snapshotAt(series: Series[], t: number): Snapshot {
    const rows: WatchRow[] = [];
    const symbols: SymbolInfo[] = [];
    const byId = new Map<string, Series>();
    const prices = new Map<string, number>();
    for (const s of series) {
      const n = s.openMs.length;
      while (s.i < n && s.openMs[s.i]! <= t - BAR_MS) s.i++;
      while (s.j < n && s.openMs[s.j]! < t - DAY_MS) s.j++;
      const last = s.i - 1;
      if (last < 0 || s.openMs[last]! < t - BAR_MS - QUIET_MS || s.j > last) continue;
      const price = s.c[last]!;
      const base = s.o[s.j]!;
      rows.push({
        id: s.sym.id,
        price,
        chgPct: base > 0 ? (price / base - 1) * 100 : null,
        volUsd: s.qvSum[last + 1]! - s.qvSum[s.j]!,
        fundingRate: null,
        nextFundingTime: null,
        oiUsd: null,
        oiChgPct: null,
      });
      symbols.push(info(s.sym));
      byId.set(s.sym.id, s);
      prices.set(s.sym.id, price);
    }
    const dayStart = Math.floor(t / DAY_MS) * DAY_MS;
    return {
      tMs: t,
      rows,
      symbols,
      price: (id) => prices.get(id) ?? null,
      dayOpen: (id) => {
        const s = byId.get(id);
        if (!s) return null;
        const k = lowerBound(s.openMs, dayStart);
        return k < s.openMs.length && s.openMs[k]! <= t ? s.o[k]! : null;
      },
    };
  }
}
