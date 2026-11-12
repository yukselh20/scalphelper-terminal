import { ema, type Candle, type TimeframeId } from '@scalphelper/shared';

/** Applies a live bar to the candle list in place. */
export function mergeBar(candles: Candle[], bar: Candle): 'updated' | 'appended' | 'ignored' {
  const last = candles[candles.length - 1];
  if (!last || bar.t > last.t) {
    candles.push(bar);
    return 'appended';
  }
  if (bar.t === last.t) {
    candles[candles.length - 1] = bar;
    return 'updated';
  }
  return 'ignored';
}

export function emaPoints(candles: Candle[], period: number): { time: number; value: number }[] {
  const values = ema(candles.map((c) => c.c), period);
  const out: { time: number; value: number }[] = [];
  values.forEach((value, i) => {
    if (value != null) out.push({ time: candles[i]!.t, value });
  });
  return out;
}

/** Open time (seconds) of the bar that contains the moment `tMs`; the last bar for later moments. */
export function barTimeFor(candles: Candle[], tMs: number): number | null {
  const tSec = tMs / 1000;
  for (let i = candles.length - 1; i >= 0; i--) {
    if (candles[i]!.t <= tSec) return candles[i]!.t;
  }
  return null;
}

const FIXED_SECONDS: Record<Exclude<TimeframeId, '1mo'>, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14_400,
  '1d': 86_400,
  '1w': 604_800,
};

/** When the candle that opened at `barOpenSec` closes, in unix milliseconds. */
export function candleCloseMs(barOpenSec: number, tf: TimeframeId): number {
  if (tf === '1mo') {
    const open = new Date(barOpenSec * 1000);
    return Date.UTC(open.getUTCFullYear(), open.getUTCMonth() + 1, 1);
  }
  return (barOpenSec + FIXED_SECONDS[tf]) * 1000;
}
