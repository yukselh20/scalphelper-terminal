import { emaOf } from '../../indicators/math';
import { TIMEFRAMES, timeframeLabel, type TimeframeId } from '../../timeframes';
import { missing } from '../missing';
import type { CheckDef } from '../types';

export const ALL_TIMEFRAMES: TimeframeId[] = TIMEFRAMES.map((t) => t.id);

/** The last closed close against its EMA: above leans long, below short. Names that candle's colour. */
export const trend: CheckDef = {
  id: 'trend',
  name: 'Trend',
  role: 'direction',
  inputs: [
    { key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: ALL_TIMEFRAMES },
    { key: 'length', label: 'EMA length', type: 'int', default: 50, min: 2, max: 500 },
  ],
  label: (params) => `Trend ${timeframeLabel(params.tf as TimeframeId)}`,
  needs: (params) => [{ kind: 'candles', tf: params.tf as TimeframeId }],
  evaluate(data, params) {
    const tf = params.tf as TimeframeId;
    const length = params.length as number;
    const absent = missing(data, { kind: 'candles', tf });
    if (absent) return absent;
    const closed = data.candles[tf]!.slice(0, -1);
    if (closed.length < length + 1) return { lean: 'na', text: 'n/a · not enough history' };
    const last = closed[closed.length - 1]!;
    const ema = emaOf(closed.map((c) => c.c), length)[closed.length - 1];
    if (ema == null) return { lean: 'na', text: 'n/a · not enough history' };
    const colour = last.c > last.o ? 'green' : last.c < last.o ? 'red' : 'flat';
    const side = last.c > ema ? 'above' : last.c < ema ? 'below' : 'at';
    return { lean: side === 'above' ? 'long' : side === 'below' ? 'short' : 'neutral', text: `${side} EMA ${length} · last candle ${colour}` };
  },
};
