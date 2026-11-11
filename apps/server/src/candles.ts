import { toBinanceInterval, toBinanceSymbol, toOiPeriod, type Candle, type OiPoint, type TimeframeId } from '@scalphelper/shared';
import type { BinanceRest } from './binanceRest';
import type { PriorityLimiter } from './limiter';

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

/** Chart data. Always high priority so it is never queued behind the OI sweep or backfill. */
export class CandleService {
  constructor(
    private readonly rest: BinanceRest,
    private readonly limiter: PriorityLimiter,
  ) {}

  async candles(id: string, tf: TimeframeId, limit = 1000): Promise<Candle[]> {
    const raw = await this.limiter.run(
      () => this.rest.get('/fapi/v1/klines', { symbol: toBinanceSymbol(id), interval: toBinanceInterval(tf), limit }),
      'high',
    );
    return parseKlines(raw);
  }

  async oiHistory(id: string, tf: TimeframeId, candleTimesSec: number[]): Promise<OiPoint[]> {
    const raw = await this.limiter.run(
      () => this.rest.get<any>('/futures/data/openInterestHist', { symbol: toBinanceSymbol(id), period: toOiPeriod(tf), limit: 500 }),
      'high',
    );
    if (!Array.isArray(raw)) return [];
    const points = raw.map((p) => ({ tMs: Number(p?.timestamp), oi: Number(p?.sumOpenInterest) }));
    return forwardFillOi(candleTimesSec, points);
  }
}
