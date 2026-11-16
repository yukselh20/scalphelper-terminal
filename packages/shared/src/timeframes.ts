// The only place that knows Binance interval strings. '1m' is one minute, '1mo' is one month
// (Binance spells month '1M', which differs from minute only by case).
export const TIMEFRAMES = [
  { id: '1m', label: '1m', binance: '1m', oiPeriod: '5m' },
  { id: '5m', label: '5m', binance: '5m', oiPeriod: '5m' },
  { id: '15m', label: '15m', binance: '15m', oiPeriod: '15m' },
  { id: '30m', label: '30m', binance: '30m', oiPeriod: '30m' },
  { id: '1h', label: '1h', binance: '1h', oiPeriod: '1h' },
  { id: '4h', label: '4h', binance: '4h', oiPeriod: '4h' },
  { id: '1d', label: 'D', binance: '1d', oiPeriod: '1d' },
  { id: '1w', label: '1W', binance: '1w', oiPeriod: '1d' },
  { id: '1mo', label: 'M', binance: '1M', oiPeriod: '1d' },
] as const;

export type TimeframeId = (typeof TIMEFRAMES)[number]['id'];
export type OiPeriod = (typeof TIMEFRAMES)[number]['oiPeriod'];

const byId = new Map<string, (typeof TIMEFRAMES)[number]>(TIMEFRAMES.map((t) => [t.id, t]));

export function isTimeframeId(value: string): value is TimeframeId {
  return byId.has(value);
}

function entry(tf: TimeframeId) {
  const found = byId.get(tf);
  if (!found) throw new Error(`Unknown timeframe: ${String(tf)}`);
  return found;
}

export function toBinanceInterval(tf: TimeframeId): string {
  return entry(tf).binance;
}

export function toOiPeriod(tf: TimeframeId): OiPeriod {
  return entry(tf).oiPeriod;
}

export function timeframeLabel(tf: TimeframeId): string {
  return entry(tf).label;
}

const MINUTE = 60_000;
const BAR_MS: Record<TimeframeId, number> = {
  '1m': MINUTE,
  '5m': 5 * MINUTE,
  '15m': 15 * MINUTE,
  '30m': 30 * MINUTE,
  '1h': 60 * MINUTE,
  '4h': 240 * MINUTE,
  '1d': 1440 * MINUTE,
  '1w': 7 * 1440 * MINUTE,
  '1mo': 30 * 1440 * MINUTE,
};

/** Length of one bar in milliseconds (a month counts as 30 days). */
export function timeframeMs(tf: TimeframeId): number {
  const ms = BAR_MS[tf];
  if (ms === undefined) throw new Error(`Unknown timeframe: ${String(tf)}`);
  return ms;
}

/** Reverse lookup for frames coming back from Binance ('1M' -> '1mo'). */
export function fromBinanceInterval(interval: string): TimeframeId | null {
  return TIMEFRAMES.find((t) => t.binance === interval)?.id ?? null;
}
