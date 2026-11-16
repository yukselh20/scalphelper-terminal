import { sma, source, type Series } from './math';
import type { Candle } from '../types';
import { rsiOf } from './rsi';
import { divergenceInputs, divergenceMarks } from './divergence';
import type { IndicatorDef } from './types';

/** Where each value sits inside the range of its last `length` values, 0 to 100 (0 when there is no range). */
function stochastic(values: Series, length: number): Series {
  return values.map((value, i) => {
    if (value == null || i < length - 1) return null;
    let low = Infinity;
    let high = -Infinity;
    for (let j = i - length + 1; j <= i; j++) {
      const v = values[j];
      if (v == null) return null;
      low = Math.min(low, v);
      high = Math.max(high, v);
    }
    return high === low ? 0 : ((value - low) / (high - low)) * 100;
  });
}

/** Stoch RSI %K of the closes: RSI, its stochastic over `stochLength`, smoothed over `k`. */
export function stochK(candles: Candle[], rsiLength: number, stochLength: number, k: number): Series {
  return sma(stochastic(rsiOf(source(candles, 'close'), rsiLength), stochLength), k);
}

export const stochrsi: IndicatorDef = {
  id: 'stochrsi',
  name: 'Stochastic RSI',
  short: 'Stoch RSI',
  placement: 'pane',
  inputs: [
    { key: 'rsiLength', label: 'RSI length', type: 'int', default: 14, min: 1, max: 500 },
    { key: 'stochLength', label: 'Stochastic length', type: 'int', default: 14, min: 1, max: 500 },
    { key: 'k', label: '%K smoothing', type: 'int', default: 3, min: 1, max: 100 },
    { key: 'd', label: '%D smoothing', type: 'int', default: 3, min: 1, max: 100 },
    ...divergenceInputs(20, 80),
  ],
  plots: [
    { key: 'k', label: '%K', kind: 'line', color: '#4aa3ff' },
    { key: 'd', label: '%D', kind: 'line', color: '#ff9f43' },
  ],
  guides: [{ value: 80 }, { value: 20 }],
  format: 'number',
  compute({ candles }, params) {
    const k = stochK(candles, params.rsiLength as number, params.stochLength as number, params.k as number);
    return { values: { k, d: sma(k, params.d as number) }, marks: divergenceMarks(candles, k, 'k', 'Stoch RSI', params, 'Stoch') };
  },
};
