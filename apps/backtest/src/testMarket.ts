import type { Candle, RatioPoint, SymbolInfo, WatchRow } from '@scalphelper/shared';
import { bullishCloses, fromCloses } from '../../../packages/shared/src/indicators/testSeries';
import type { Snapshot } from './market';
import type { HistoryAt, TimelineLike } from './replay';

// Test helpers: a synthetic market whose every value is a function of the check time.

const MIN = 60_000;
const HOUR = 3_600_000;

/** Ten flat bars, then the bullish series: an RSI and %K bullish divergence confirmed 3 bars ago. */
const BULL = [...new Array<number>(10).fill(bullishCloses()[0]!), ...bullishCloses()].slice(0, 72);
export const BULL_CANDLES: Candle[] = fromCloses(BULL);
/** The same shape `hours` later: a different divergence (other pivot times). */
export const shiftedBull = (hours: number): Candle[] => BULL_CANDLES.map((c) => ({ ...c, t: c.t + hours * 3600 }));
/** No divergence at all: a steady rise. */
export const NO_DIV: Candle[] = fromCloses(Array.from({ length: 72 }, (_, i) => 100 + i));

export const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 4, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });

export interface CoinAt {
  chgPct: number;
  volUsd?: number;
  price?: number;
  dayOpen?: number;
  /** Newest 5m long share in percent (default 40: shorts majority, below the 7-day p20). */
  long?: number;
  candles?: Candle[];
}

/** A market where `coins(t)` gives each coin's state at check time t (absent = not trading). */
export function syntheticMarket(coins: (t: number) => Record<string, CoinAt>) {
  const calls = { candles: 0 };
  const timeline: TimelineLike = {
    *snapshots(fromMs, toMs) {
      for (let t = Math.ceil(fromMs / (15 * MIN)) * 15 * MIN; t <= toMs; t += 15 * MIN) yield snapshotAt(t);
    },
  };
  const snapshotAt = (t: number): Snapshot => {
    const now = coins(t);
    const rows: WatchRow[] = Object.entries(now).map(([id, c]) => ({ id, price: c.price ?? 2, chgPct: c.chgPct, volUsd: c.volUsd ?? 100e6, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null }));
    return {
      tMs: t,
      rows,
      symbols: Object.keys(now).map(sym),
      price: (id) => (now[id] ? (now[id]!.price ?? 2) : null),
      dayOpen: (id) => (now[id] ? (now[id]!.dayOpen ?? 1) : null),
    };
  };
  const ratios = (long: number, t: number): { p5m: RatioPoint[]; p1h: RatioPoint[] } => {
    const end5 = Math.floor((t - 5 * MIN) / (5 * MIN)) * 5 * MIN;
    const end1 = Math.floor((t - 5 * MIN) / HOUR) * HOUR;
    return {
      p5m: [{ t: end5, long: long / 100, short: 1 - long / 100 }],
      p1h: Array.from({ length: 168 }, (_, i) => {
        const v = (46 + (i % 10)) / 100;
        return { t: end1 - (167 - i) * HOUR, long: v, short: 1 - v };
      }),
    };
  };
  const history: HistoryAt = {
    candlesAt: (binance, _tf, t) => {
      calls.candles++;
      return coins(t)[`${binance}_PERP`]?.candles ?? BULL_CANDLES;
    },
    ratiosAt: (binance, t) => ratios(coins(t)[`${binance}_PERP`]?.long ?? 40, t),
  };
  return { timeline, history, snapshotAt, ratios, calls };
}
