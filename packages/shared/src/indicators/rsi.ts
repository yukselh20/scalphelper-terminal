import { rma, source, type Series, type Source } from './math';
import { divergenceInputs, divergenceMarks } from './divergence';
import type { IndicatorDef } from './types';

/** Wilder's RSI of a series; null for the first `length` values. */
export function rsiOf(values: number[], length: number): Series {
  const gains: Series = [null];
  const losses: Series = [null];
  for (let i = 1; i < values.length; i++) {
    const change = values[i]! - values[i - 1]!;
    gains.push(Math.max(change, 0));
    losses.push(Math.max(-change, 0));
  }
  const avgGain = rma(gains, length);
  const avgLoss = rma(losses, length);
  return values.map((_, i) => {
    const gain = avgGain[i];
    const loss = avgLoss[i];
    if (gain == null || loss == null) return null;
    // No losses: 100 by definition. No movement at all: neither side wins, so the middle.
    if (loss === 0) return gain === 0 ? 50 : 100;
    return 100 - 100 / (1 + gain / loss);
  });
}

export const rsi: IndicatorDef = {
  id: 'rsi',
  name: 'Relative Strength Index',
  short: 'RSI',
  placement: 'pane',
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 14, min: 1, max: 500 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
    ...divergenceInputs(30, 70),
  ],
  plots: [{ key: 'rsi', label: 'RSI', kind: 'line', color: '#b28cff' }],
  guides: [{ value: 70 }, { value: 30 }],
  format: 'number',
  compute({ candles }, params) {
    const values = rsiOf(source(candles, params.source as Source), params.length as number);
    return { values: { rsi: values }, marks: divergenceMarks(candles, values, 'rsi', 'RSI', params) };
  },
};
