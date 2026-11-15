import { emaOf, source, type Source } from './math';
import type { IndicatorDef } from './types';

export const ema: IndicatorDef = {
  id: 'ema',
  name: 'Exponential Moving Average',
  short: 'EMA',
  placement: 'overlay',
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 50, min: 1, max: 1000 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],
  plots: [{ key: 'ema', label: 'EMA', kind: 'line', color: '#e0a82e' }],
  format: 'price',
  compute({ candles }, params) {
    return { values: { ema: emaOf(source(candles, params.source as Source), params.length as number) } };
  },
};
