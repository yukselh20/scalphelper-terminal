import { formatValue, JOURNAL, stopPctOf, type AxisFormat, type TradeSide } from '@scalphelper/shared';
import { roundToFormat } from './alertLines';

export interface TradeMenuItem {
  side: TradeSide;
  stop: number;
  text: string;
}

/**
 * What a right-click at a price offers for the journal: the price is the stop, so below the last
 * price it is a long and above it a short. Null too close to the price for a stop, or too far.
 */
export function tradeItemAt(raw: number | null, last: number | null, format: AxisFormat): TradeMenuItem | null {
  if (raw === null || last === null || !(raw > 0) || !(last > 0)) return null;
  const stop = roundToFormat(raw, format);
  const side: TradeSide = stop < last ? 'long' : 'short';
  const pct = stopPctOf(side, last, stop);
  if (pct < JOURNAL.minStopPct || pct > JOURNAL.maxStopPct) return null;
  return { side, stop, text: `Log ${side}, stop ${formatValue(format, stop)}` };
}
