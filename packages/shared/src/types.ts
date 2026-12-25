import type { AlertEntry } from './alerts';
import type { DepthReading, Fundamentals } from './overview';
import type { TimeframeId } from './timeframes';

export interface SymbolInfo {
  id: string;
  exchange: 'binance';
  base: string;
  quote: string;
  priceDecimals: number;
  /** Decimals of a quantity in coins (Binance `quantityPrecision`); open interest is shown with these. */
  qtyDecimals: number;
  fundingIntervalHours: number;
  /** `tradfi`: stocks, metals and similar (Binance contract type TRADIFI_PERPETUAL). */
  kind: 'crypto' | 'tradfi';
}

/** One watchlist row. Values are null until the backend has received them. */
export interface WatchRow {
  id: string;
  price: number | null;
  chgPct: number | null;
  volUsd: number | null;
  /** Percent, e.g. 0.01 means 0.01 %. */
  fundingRate: number | null;
  /** Unix milliseconds. */
  nextFundingTime: number | null;
  oiUsd: number | null;
  oiChgPct: number | null;
}

/** `t` is the bar open time in unix seconds. */
export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

/** Open interest in coins at candle time `t` (unix seconds). */
export interface OiPoint {
  t: number;
  oi: number;
}

export type BinanceStatus = 'up' | 'reconnecting';

export interface Health {
  ok: boolean;
  binance: { rest: boolean; ws: boolean };
  proxy: boolean;
  symbols: number;
  oiWindowMin: number;
  /** Binance request weight used in the current minute, and the limit. */
  weight: { used: number; limit: number };
  /** OI-history requests in the last 5 minutes, and the limit. */
  oiHist: { used: number; limit: number };
  /** How long the OI sweep over all symbols should take, and how long the latest one took. */
  sweep: { targetSec: number; actualSec: number };
}

export type ServerMsg =
  | { type: 'watchlist'; snapshot: boolean; rows: WatchRow[] }
  | { type: 'kline'; symbol: string; interval: TimeframeId; bar: Candle }
  | { type: 'oi'; symbol: string; t: number; oi: number }
  | { type: 'status'; binance: BinanceStatus }
  | { type: 'error'; message: string }
  /** Once a second for the window's overview coin. */
  | ({ type: 'depth'; symbol: string } & DepthReading)
  /** On change for the window's overview coin, in the futures contract's units; null = no spot market. */
  | { type: 'spot'; symbol: string; price: number | null }
  /** One CoinGecko record, sent to every window when it changes outside the table refresh. */
  | { type: 'fundamentals'; record: Fundamentals }
  /** New alerts of one check and rule: only these give a toast, sound and notification. */
  | { type: 'alertFired'; entries: AlertEntry[]; groupTitle?: string }
  /** Once on connect: entries fired while no window was connected and not yet acknowledged. */
  | { type: 'alertMissed'; count: number; entries: AlertEntry[] }
  /** The rule list changed; windows re-read it. */
  | { type: 'alertRules'; rev: number }
  /** The trade journal changed; windows re-read it. */
  | { type: 'journal'; rev: number };

export interface ChartPair {
  symbol: string;
  interval: TimeframeId;
}

/**
 * Everything one browser window needs from the server, sent whole each time (so it can simply be
 * sent again after a reconnect).
 */
export type ClientMsg = {
  type: 'view';
  /** Mounted panes: live `kline` messages are pushed for these. */
  charts: ChartPair[];
  /** Symbols that get the fast OI poll and `oi` messages. */
  fast: string[];
  /** Kept warm on the server, most important first; nothing is pushed for these. */
  preload: ChartPair[];
  /**
   * Symbols of `fast` and `charts` shown only by reference panels (not the active coin): their OI
   * is polled and refreshed in the reference lane. Missing = none.
   */
  reference?: string[];
  /** The coin the Market Overview panel shows: depth, spot and its website are served for it. */
  overview?: string;
};
