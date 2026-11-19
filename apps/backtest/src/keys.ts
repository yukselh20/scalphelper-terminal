// Bucket keys and calendar helpers.

const UM = 'data/futures/um';
export const KLINES_PREFIX = `${UM}/monthly/klines/`;
export const kline15mPrefix = (s: string) => `${UM}/monthly/klines/${s}/15m/`;
export const klineKey = (s: string, tf: '1m' | '15m' | '1h' | '4h', month: string) => `${UM}/monthly/klines/${s}/${tf}/${s}-${tf}-${month}.zip`;
export const fundingKey = (s: string, month: string) => `${UM}/monthly/fundingRate/${s}/${s}-fundingRate-${month}.zip`;
export const metricsKey = (s: string, day: string) => `${UM}/daily/metrics/${s}/${s}-metrics-${day}.zip`;

export const DAY_MS = 86_400_000;
export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);
export const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const monthStartMs = (month: string) => Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1);
export const nextMonth = (month: string) => monthOf(monthStartMs(month) + 32 * DAY_MS);
/** End of `month` (start of the next one), ms. */
export const monthEndMs = (month: string) => monthStartMs(nextMonth(month));

/** Months from `from` to `to`, both included (YYYY-MM). */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to; m = nextMonth(m)) out.push(m);
  return out;
}

/** The month in a monthly kline key (`…-2025-01.zip`). */
export const monthInKey = (key: string) => /-(\d{4}-\d{2})\.zip$/.exec(key)?.[1] ?? null;
