import { toBinanceInterval, toBinanceSymbol, type Candle, type FundingSample, type MinuteTrade, type OiPeriod, type OiPoint, type TimeframeId } from '@scalphelper/shared';
import type { BinanceRest } from './binanceRest';
import type { Budget, Lane, RunOptions } from './budget';
import { costOf } from './weights';

/** Binance kline rows -> candles (`t` = open time in seconds). */
export function parseKlines(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) return [];
  const out: Candle[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const candle: Candle = { t: Number(row[0]) / 1000, o: Number(row[1]), h: Number(row[2]), l: Number(row[3]), c: Number(row[4]), v: Number(row[5]) };
    if (Object.values(candle).every(Number.isFinite)) out.push(candle);
  }
  return out;
}

/**
 * Puts open-interest points onto candle times. Each candle gets the newest point known at its close
 * (the last candle, still open, gets the newest point of all). Candles older than the first point get none.
 */
export function forwardFillOi(candleTimesSec: number[], points: { tMs: number; oi: number }[]): OiPoint[] {
  const sorted = points.filter((p) => Number.isFinite(p.tMs) && Number.isFinite(p.oi)).sort((a, b) => a.tMs - b.tMs);
  const out: OiPoint[] = [];
  let index = -1;
  for (let i = 0; i < candleTimesSec.length; i++) {
    const next = candleTimesSec[i + 1];
    const limit = next === undefined ? Infinity : next * 1000;
    while (index + 1 < sorted.length && sorted[index + 1]!.tMs <= limit) index++;
    if (index >= 0) out.push({ t: candleTimesSec[i]!, oi: sorted[index]!.oi });
  }
  return out;
}

/**
 * Puts open-interest points onto candle times without carrying any value forward: each candle gets
 * the newest point after its open and up to its close, or none. A hole in Binance's history stays a
 * hole, so a reader that compares two bars can tell.
 */
export function oiAtClose(candleTimesSec: number[], barSec: number, points: { tMs: number; oi: number }[]): OiPoint[] {
  const sorted = points.filter((p) => Number.isFinite(p.tMs) && Number.isFinite(p.oi)).sort((a, b) => a.tMs - b.tMs);
  const out: OiPoint[] = [];
  let index = -1;
  for (const t of candleTimesSec) {
    while (index + 1 < sorted.length && sorted[index + 1]!.tMs <= (t + barSec) * 1000) index++;
    const point = sorted[index];
    if (point && point.tMs > t * 1000) out.push({ t, oi: point.oi });
  }
  return out;
}

/** Most points Binance returns for one OI-history request. */
export const OI_HIST_PAGE = 500;

/** Most trades Binance returns for one aggTrades request. */
const TRADES_PAGE = 1000;
/** Its error code for a time before the last 48 h. */
const TOO_OLD = '-4166';

/** A Binance GET that waits for room in the caller's lane first. */
export function budgetedGet<T = unknown>(rest: BinanceRest, budget: Budget, lane: Lane, path: string, params?: Record<string, string | number>, options?: RunOptions): Promise<T> {
  return budget.run(lane, costOf(path, params), () => rest.get<T>(path, params), options);
}

/** Candle and OI-history requests to Binance. The caller's lane decides who waits when the budget is tight. */
export class CandleService {
  constructor(
    private readonly rest: BinanceRest,
    private readonly budget: Budget,
  ) {}

  async candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Candle[]> {
    const raw = await budgetedGet(this.rest, this.budget, lane, '/fapi/v1/klines', { symbol: toBinanceSymbol(id), interval: toBinanceInterval(tf), limit });
    return parseKlines(raw);
  }

  /**
   * Up to OI_HIST_PAGE points of OI history (in coins), oldest first: the newest ones, or with
   * `endTimeMs` the newest at or before that time (an older page).
   */
  async oiHist(id: string, period: OiPeriod, lane: Lane, endTimeMs?: number): Promise<{ tMs: number; oi: number }[]> {
    const params: Record<string, string | number> = { symbol: toBinanceSymbol(id), period, limit: OI_HIST_PAGE };
    if (endTimeMs !== undefined) params.endTime = endTimeMs;
    const raw = await budgetedGet<any>(this.rest, this.budget, lane, '/futures/data/openInterestHist', params);
    if (!Array.isArray(raw)) return [];
    return raw.map((p) => ({ tMs: Number(p?.timestamp), oi: Number(p?.sumOpenInterest) })).filter((p) => Number.isFinite(p.tMs) && Number.isFinite(p.oi));
  }

  /** 1m candles of a time range (the trade journal), alerts lane. */
  async klines(id: string, query: { startTime?: number; endTime?: number; limit: number }): Promise<Candle[]> {
    const params: Record<string, string | number> = { symbol: toBinanceSymbol(id), interval: '1m', limit: query.limit };
    if (query.startTime !== undefined) params.startTime = query.startTime;
    if (query.endTime !== undefined) params.endTime = query.endTime;
    return parseKlines(await budgetedGet(this.rest, this.budget, 'alerts', '/fapi/v1/klines', params));
  }

  /**
   * Every trade of one minute, oldest first, alerts lane; null once Binance does not keep it any more
   * (aggTrades reach back 48 h). Trades of the insurance fund and ADL are not in it.
   */
  async minuteTrades(id: string, minute: number): Promise<MinuteTrade[] | null> {
    const symbol = toBinanceSymbol(id);
    const out: MinuteTrade[] = [];
    let last: number | null = null;
    for (;;) {
      let raw: any;
      try {
        // By time first, then by id: more than one page can share a millisecond.
        const from: Record<string, number> = last === null ? { startTime: minute, endTime: minute + 59_999 } : { fromId: last + 1 };
        raw = await budgetedGet<any>(this.rest, this.budget, 'alerts', '/fapi/v1/aggTrades', { symbol, ...from, limit: TRADES_PAGE });
      } catch (err) {
        if (err instanceof Error && err.message.includes(TOO_OLD)) return null;
        throw err;
      }
      if (!Array.isArray(raw)) throw new Error('Binance sent no trade list');
      for (const row of raw) {
        const [a, t, price] = [Number(row?.a), Number(row?.T), Number(row?.p)];
        if (![a, t, price].every(Number.isFinite) || (last !== null && a !== last + 1)) throw new Error('Trades are missing in the list from Binance');
        last = a;
        if (t >= minute + 60_000) return out;
        out.push({ t, price });
      }
      if (raw.length < TRADES_PAGE) return out;
    }
  }

  /** Settled funding rates from `startTime` on in percent, oldest first (100 reach over 4 days even hourly), alerts lane. */
  async fundingRates(id: string, startTime: number): Promise<FundingSample[]> {
    const raw = await budgetedGet<any>(this.rest, this.budget, 'alerts', '/fapi/v1/fundingRate', { symbol: toBinanceSymbol(id), startTime, limit: 100 });
    if (!Array.isArray(raw)) throw new Error('Binance sent no funding list');
    return raw.map((r) => ({ t: Number(r?.fundingTime), rate: Number(r?.fundingRate) * 100 })).filter((r) => Number.isFinite(r.t) && Number.isFinite(r.rate));
  }
}
