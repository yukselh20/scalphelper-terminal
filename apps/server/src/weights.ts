/**
 * What a Binance REST call costs. `fapi` calls spend request weight (2,400 per minute per IP);
 * `/futures/data/*` calls send no weight header and have their own limit of 1,000 requests per
 * 5 minutes per IP. Numbers recorded from live headers on 2026-11-14 (fixtures/weights.json).
 */
export type Cost = { budget: 'weight'; weight: number } | { budget: 'oiHist' };

/** Recorded tiers: up to 100 bars 1, up to 500 bars 2, up to 1,000 bars 5, more 10. */
export function klineWeight(limit: number): number {
  if (limit <= 100) return 1;
  if (limit <= 500) return 2;
  if (limit <= 1000) return 5;
  return 10;
}

const FIXED: Record<string, number> = {
  '/fapi/v1/ping': 1,
  '/fapi/v1/exchangeInfo': 1,
  '/fapi/v1/openInterest': 1,
  // By the docs and live (2026-12-25), whatever the limit.
  '/fapi/v1/aggTrades': 20,
  // Its own limit is 500 per 5 minutes, far above what the journal asks.
  '/fapi/v1/fundingRate': 1,
  // Binance sends no weight header for fundingInfo.
  '/fapi/v1/fundingInfo': 0,
};

const KLINE_DEFAULT_LIMIT = 500;

/** Binance's documented tiers for `/fapi/v1/depth` (live: limit 1000 cost 20 on 2026-11-17). */
export function depthWeight(limit: number): number {
  if (limit <= 50) return 2;
  if (limit <= 100) return 5;
  if (limit <= 500) return 10;
  return 20;
}

const DEPTH_DEFAULT_LIMIT = 500;

export function costOf(path: string, params?: Record<string, string | number>): Cost {
  if (path.startsWith('/futures/data/')) return { budget: 'oiHist' };
  if (path === '/fapi/v1/depth') {
    const limit = Number(params?.limit ?? DEPTH_DEFAULT_LIMIT);
    return { budget: 'weight', weight: depthWeight(Number.isFinite(limit) ? limit : DEPTH_DEFAULT_LIMIT) };
  }
  if (path === '/fapi/v1/klines') {
    const limit = Number(params?.limit ?? KLINE_DEFAULT_LIMIT);
    return { budget: 'weight', weight: klineWeight(Number.isFinite(limit) ? limit : KLINE_DEFAULT_LIMIT) };
  }
  return { budget: 'weight', weight: FIXED[path] ?? 1 };
}
