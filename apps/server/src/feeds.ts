import { fromBinanceInterval, toSymbolId, type Candle, type TimeframeId } from '@scalphelper/shared';

export interface TickerUpdate {
  id: string;
  price: number;
  chgPct: number;
  volUsd: number;
}

export interface MarkUpdate {
  id: string;
  markPrice: number;
  /** Percent: Binance's 0.0001 becomes 0.01. */
  fundingRate: number;
  nextFundingTime: number;
}

export interface KlineUpdate {
  symbolId: string;
  interval: TimeframeId;
  bar: Candle;
  closed: boolean;
}

const allFinite = (...values: number[]) => values.every(Number.isFinite);

/** `!ticker@arr` payload (an array; Binance sends it in partial frames). */
export function parseTickerArr(data: unknown): TickerUpdate[] {
  if (!Array.isArray(data)) return [];
  const out: TickerUpdate[] = [];
  for (const d of data) {
    if (!d || typeof d.s !== 'string') continue;
    const price = Number(d.c);
    const chgPct = Number(d.P);
    const volUsd = Number(d.q);
    if (!allFinite(price, chgPct, volUsd)) continue;
    out.push({ id: toSymbolId(d.s), price, chgPct, volUsd });
  }
  return out;
}

/** `!markPrice@arr@1s` payload. */
export function parseMarkArr(data: unknown): MarkUpdate[] {
  if (!Array.isArray(data)) return [];
  const out: MarkUpdate[] = [];
  for (const d of data) {
    if (!d || typeof d.s !== 'string') continue;
    const markPrice = Number(d.p);
    const rate = Number(d.r);
    const nextFundingTime = Number(d.T);
    if (!allFinite(markPrice, rate, nextFundingTime)) continue;
    out.push({ id: toSymbolId(d.s), markPrice, fundingRate: rate * 100, nextFundingTime });
  }
  return out;
}

/** `<symbol>@kline_<interval>` payload. */
export function parseKline(data: any): KlineUpdate | null {
  if (!data || data.e !== 'kline' || typeof data.s !== 'string' || !data.k) return null;
  const k = data.k;
  const interval = fromBinanceInterval(String(k.i));
  if (!interval) return null;
  const bar: Candle = { t: Number(k.t) / 1000, o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v) };
  if (!allFinite(bar.t, bar.o, bar.h, bar.l, bar.c, bar.v)) return null;
  return { symbolId: toSymbolId(data.s), interval, bar, closed: Boolean(k.x) };
}
