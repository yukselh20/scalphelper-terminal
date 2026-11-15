import { sma, source, stdev, type Source } from './math';
import type { IndicatorDef } from './types';

export const bb: IndicatorDef = {
  id: 'bb',
  name: 'Bollinger Bands',
  short: 'BB',
  placement: 'overlay',
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 20, min: 1, max: 1000 },
    { key: 'mult', label: 'Deviations', type: 'float', default: 2, min: 0.1, max: 20, step: 0.1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],
  plots: [
    { key: 'basis', label: 'Basis', kind: 'line', color: '#e0a82e' },
    { key: 'upper', label: 'Upper', kind: 'line', color: '#5b8def' },
    { key: 'lower', label: 'Lower', kind: 'line', color: '#5b8def' },
  ],
  fills: [{ from: 'upper', to: 'lower', color: 'rgba(91, 141, 239, 0.08)' }],
  format: 'price',
  compute({ candles }, params) {
    const length = params.length as number;
    const mult = params.mult as number;
    const values = source(candles, params.source as Source);
    const basis = sma(values, length);
    const sd = stdev(values, length);
    return {
      values: {
        basis,
        upper: basis.map((b, i) => (b == null || sd[i] == null ? null : b + mult * sd[i]!)),
        lower: basis.map((b, i) => (b == null || sd[i] == null ? null : b - mult * sd[i]!)),
      },
    };
  },
};
