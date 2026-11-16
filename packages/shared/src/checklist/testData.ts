// Test helpers for checklist rows. Not exported from the package.
import type { SymbolInfo, WatchRow } from '../types';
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
