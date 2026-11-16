// Test helpers for checklist rows. Not exported from the package.
import type { SymbolInfo, WatchRow } from '../types';
import type { RatioPoint } from '../overview';
import type { CheckData } from './types';

export function checkData(patch: Partial<CheckData> = {}): CheckData {
  return { candles: {}, oi: {}, row: null, symbol: null, rank: null, reasons: {}, ratios: {}, fundingHist: null, depth: null, ...patch };
}

export function watchRow(patch: Partial<WatchRow> = {}): WatchRow {
  return { id: 'THEUSDT_PERP', price: 1, chgPct: 0, volUsd: 412e6, fundingRate: 0.01, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch };
}

export function symbolInfo(patch: Partial<SymbolInfo> = {}): SymbolInfo {
  return { id: 'THEUSDT_PERP', exchange: 'binance', base: 'THE', quote: 'USDT', priceDecimals: 4, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto', ...patch };
}

/**
 * Ratio points from long shares in percent, oldest first, one period apart, the newest at `end`.
 * `short` is the rest of 100 %.
 */
export function ratioSeries(values: number[], period: '5m' | '1h', end = Date.UTC(2026, 10, 17, 12)): RatioPoint[] {
  const step = period === '5m' ? 300_000 : 3_600_000;
  return values.map((v, i) => ({ t: end - (values.length - 1 - i) * step, long: v / 100, short: 1 - v / 100 }));
}
