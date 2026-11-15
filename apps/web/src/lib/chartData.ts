import type { TimeframeId } from '@scalphelper/shared';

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
