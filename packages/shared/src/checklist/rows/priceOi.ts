import { timeframeLabel, timeframeMs, type TimeframeId } from '../../timeframes';
import { missing } from '../missing';
import { needKey, type CheckDef } from '../types';

/** Thresholds are entered for 4h and scale with the square root of the bar length, as volatility does. */
export function scaledThreshold(at4h: number, tf: TimeframeId): number {
  return at4h * Math.sqrt(timeframeMs(tf) / timeframeMs('4h'));
}

/** '+6.1 %', '−3.2 %'. */
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} %`;
/** '1', '0.5', '2.45': at most two decimals. */
const short = (value: number) => String(Number(value.toFixed(2)));

const READINGS: Record<string, string> = {
  'up/up': 'new longs opening',
  'up/down': 'shorts closing',
  'down/up': 'new shorts opening',
  'down/down': 'longs closing',
};

/** Timeframes whose OI history has the same period. */
const OI_TIMEFRAMES: TimeframeId[] = ['5m', '15m', '30m', '1h', '4h', '1d'];

/** Price against open interest over the last closed bars: a reading, never a lean. */
export const priceOi: CheckDef = {
  id: 'priceOi',
  name: 'Price / OI',
  role: 'condition',
  inputs: [
    { key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: OI_TIMEFRAMES },
    { key: 'bars', label: 'Bars', type: 'int', default: 6, min: 1, max: 100 },
    { key: 'priceAt4h', label: 'Price moved beyond (% at 4h)', type: 'float', default: 1, min: 0.01, max: 100, step: 0.1 },
    { key: 'oiAt4h', label: 'OI moved beyond (% at 4h)', type: 'float', default: 2, min: 0.01, max: 100, step: 0.1 },
  ],
  label: (params) => `Price / OI ${timeframeLabel(params.tf as TimeframeId)}`,
  needs: (params) => [
    { kind: 'candles', tf: params.tf as TimeframeId },
    { kind: 'oi', tf: params.tf as TimeframeId },
  ],
  evaluate(data, params) {
    const tf = params.tf as TimeframeId;
    const bars = params.bars as number;
    const absent = missing(data, { kind: 'candles', tf }) ?? missing(data, { kind: 'oi', tf });
    if (absent) return absent;
    const closed = data.candles[tf]!.slice(0, -1);
    if (closed.length < bars + 1) return { lean: 'na', text: 'n/a · not enough history' };
    const end = closed[closed.length - 1]!;
    const start = closed[closed.length - 1 - bars]!;
    // Exactly the window's two bars: a neighbouring bar's OI would describe a different window.
    const oiAt = (t: number) => data.oi[tf]!.find((p) => p.t === t)?.oi;
    const oiStart = oiAt(start.t);
    const oiEnd = oiAt(end.t);
    // The bar that just closed: Binance publishes its point a little after the close.
    if (oiEnd === undefined) return { lean: 'na', text: `n/a · ${data.reasons[needKey({ kind: 'oi', tf })] ?? 'waiting for OI'}` };
    if (oiStart === undefined || oiStart === 0 || start.c === 0) return { lean: 'na', text: 'n/a · no OI for this window' };
    const price = (end.c / start.c - 1) * 100;
    const oi = (oiEnd / oiStart - 1) * 100;
    const priceAt = scaledThreshold(params.priceAt4h as number, tf);
    const oiAtTf = scaledThreshold(params.oiAt4h as number, tf);
    const move = (value: number, at: number) => (value > at ? 'up' : value < -at ? 'down' : 'flat');
    const reading = READINGS[`${move(price, priceAt)}/${move(oi, oiAtTf)}`] ?? 'flat';
    return { lean: 'neutral', text: `price ${signed(price)}, OI ${signed(oi)} · ${reading} (±${short(priceAt)} % / ±${short(oiAtTf)} %)` };
  },
};
