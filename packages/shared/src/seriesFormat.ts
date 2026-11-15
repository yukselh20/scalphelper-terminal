import { formatCompact, formatPrice } from './format';
import type { IndicatorDef } from './indicators/types';

/** How a series writes its values. The chart axis and the legend both go through `formatValue`, so they cannot disagree. */
export type AxisFormat =
  | { type: 'price'; precision: number; minMove: number }
  | { type: 'volume'; precision: number; /** Significant digits of shortened amounts; 3 when absent. */ digits?: number }
  | { type: 'percent' | 'number'; precision: 2 };

/** The part of a coin that decides how its numbers are written. */
export interface CoinFormat {
  /** From the coin's tick size. */
  priceDecimals: number;
  /** Decimals of a quantity in coins; open interest and volume use these. */
  qtyDecimals: number;
}

/** Used until the symbol list has arrived. */
export const FALLBACK_COIN_FORMAT: CoinFormat = { priceDecimals: 2, qtyDecimals: 0 };

export function axisFormat(format: IndicatorDef['format'], coin: CoinFormat): AxisFormat {
  if (format === 'price') return { type: 'price', precision: coin.priceDecimals, minMove: 1 / 10 ** coin.priceDecimals };
  if (format === 'volume') return { type: 'volume', precision: coin.qtyDecimals };
  // Open interest is read closely (it is the main signal), so it gets one more digit than volume.
  if (format === 'oi') return { type: 'volume', precision: coin.qtyDecimals, digits: 4 };
  return { type: format, precision: 2 };
}

export function formatValue(format: AxisFormat, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '–';
  switch (format.type) {
    case 'price':
      return formatPrice(value, format.precision);
    case 'volume':
      // Large amounts are shortened (81.2K, 5.23B; open interest 127.4K); small ones keep the coin's quantity decimals.
      if (Math.abs(value) >= 1000) return formatCompact(value, format.digits);
      return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: format.precision });
    case 'percent':
      return `${value.toFixed(2)}%`;
    default:
      return value.toFixed(2);
  }
}
