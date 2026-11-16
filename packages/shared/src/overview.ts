// Types and helpers of the Market Overview, shared by server and browser.

export type RatioKind = 'longShort' | 'topTraders' | 'exposure';
export type RatioPeriod = '5m' | '1h';

/** `t` unix ms. longShort / topTraders: shares 0–1 that sum to 1. exposure: taker volume on each side. */
export interface RatioPoint {
  t: number;
  long: number;
  short: number;
}

/** `rate` in percent per funding interval, as in WatchRow.fundingRate. */
export interface FundingSample {
  t: number;
  rate: number;
}

/** Percent values: bidPct and avgBidPct 0–100, bandPct the half-width actually measured. */
export interface DepthReading {
  t: number;
  bidPct: number;
  avgBidPct: number;
  bandPct: number;
}

export interface Fundamentals {
  /** The futures base asset, e.g. '1000PEPE'. */
  base: string;
  /** CoinGecko id. */
  id: string;
  name: string;
  category: string | null;
  website: string | null;
  marketCap: number | null;
  marketCapChgPct: number | null;
  volume24h: number | null;
  circulating: number | null;
  total: number | null;
  max: number | null;
  fdv: number | null;
  /** Unix ms of our fetch. */
  updatedAt: number;
}

export const ratioKey = (ratio: RatioKind, period: RatioPeriod) => `${ratio}:${period}`;

/** Percentile `pct` (0–100) by linear interpolation between sorted values; null for none. */
export function percentile(values: number[], pct: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (Math.min(100, Math.max(0, pct)) / 100) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Contract multiplier prefixes on Binance USDⓈ-M, longest first. */
const PREFIXES: [string, number][] = [
  ['1000000', 1e6],
  ['10000', 1e4],
  ['1000', 1e3],
  ['1M', 1e6],
];

/** '1000PEPE' → PEPE × 1000; '1MBABYDOGE' → BABYDOGE × 1e6; 'BTC' → BTC × 1. */
export function splitMultiplier(base: string): { asset: string; multiplier: number } {
  for (const [prefix, multiplier] of PREFIXES) {
    const rest = base.slice(prefix.length);
    if (base.startsWith(prefix) && /^[A-Z]/.test(rest)) return { asset: rest, multiplier };
  }
  return { asset: base, multiplier: 1 };
}
