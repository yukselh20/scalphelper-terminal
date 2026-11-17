import { emaOf, type Candle } from '@scalphelper/shared';

export type BtcRegime = 'up' | 'down' | 'flat' | 'n/a';

/** Filter readings stored on every signal. */
export interface Readings {
  btc: BtcRegime;
  /** OI (contracts) change over the 24h before the check, percent. */
  oiChgPct: number | null;
  /** Mean taker buy/sell volume ratio over the last hour. */
  takerMean: number | null;
  /** Price against the daily open, percent, positive in the setup's direction. */
  dayOpenDistPct: number | null;
}

export interface BucketSpec {
  oi: number[];
  taker: number[];
  dist: number[];
}

export const DEFAULT_BUCKETS: BucketSpec = { oi: [-5, 5], taker: [0.9, 1.1], dist: [5, 15, 30] };

const EMA_LENGTH = 50;
const FLAT_PCT = 1;

/**
 * BTC regime at a check: flat when |BTC 24h %| < 1; otherwise the last closed 4h close against the
 * EMA 50 of closed 4h closes (the forming bar, last in `btc4h`, is left out).
 */
export function btcRegime(btc4h: Candle[] | null, btcChg24h: number | null): BtcRegime {
  if (btcChg24h == null || !Number.isFinite(btcChg24h)) return 'n/a';
  if (Math.abs(btcChg24h) < FLAT_PCT) return 'flat';
  const closes = (btc4h ?? []).slice(0, -1).map((c) => c.c);
  if (closes.length < EMA_LENGTH) return 'n/a';
  const ema = emaOf(closes, EMA_LENGTH).at(-1);
  if (ema == null) return 'n/a';
  return closes.at(-1)! > ema ? 'up' : 'down';
}

/** Range label of `value` between `edges` (ascending); a value on an edge belongs to the upper range. */
export function bucket(edges: number[], value: number | null): string {
  if (value == null || !Number.isFinite(value)) return 'n/a';
  if (value < edges[0]!) return `< ${edges[0]}`;
  for (let i = 1; i < edges.length; i++) if (value < edges[i]!) return `${edges[i - 1]} … ${edges[i]}`;
  return `≥ ${edges.at(-1)}`;
}

export function dayOpenDistPct(side: 'long' | 'short', price: number | null, dayOpen: number | null): number | null {
  if (price == null || dayOpen == null || !(dayOpen > 0)) return null;
  const pct = (price / dayOpen - 1) * 100;
  return side === 'long' ? pct : -pct;
}

export function oiChangePct(oiNow: number | null, oi24hAgo: number | null): number | null {
  if (oiNow == null || oi24hAgo == null || !(oi24hAgo > 0)) return null;
  return (oiNow / oi24hAgo - 1) * 100;
}
