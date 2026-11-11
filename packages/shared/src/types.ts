import type { TimeframeId } from './timeframes';

export interface SymbolInfo {
  id: string;
  exchange: 'binance';
  base: string;
  quote: string;
  priceDecimals: number;
  fundingIntervalHours: number;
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
}

export type ServerMsg =
  | { type: 'watchlist'; snapshot: boolean; rows: WatchRow[] }
  | { type: 'kline'; symbol: string; interval: TimeframeId; bar: Candle }
  | { type: 'oi'; symbol: string; t: number; oi: number }
  | { type: 'status'; binance: BinanceStatus }
  | { type: 'error'; message: string };

export type ClientMsg = { type: 'watch'; symbol: string; interval: TimeframeId };
