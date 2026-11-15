import { source, type Series, type Source } from './math';
import type { IndicatorDef } from './types';

/**
 * Linear regression channel: the least-squares line through the last `length` bars, with a band
 * `deviation` standard deviations of the residuals either side. It exists only on those bars and
 * is refitted whenever a bar is added. Our own implementation.
 */
export const linreg: IndicatorDef = {
  id: 'linreg',
  name: 'Linear Regression Channel',
  short: 'LinReg',
  placement: 'overlay',
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 100, min: 2, max: 1000 },
    { key: 'deviation', label: 'Deviations', type: 'float', default: 2, min: 0, max: 20, step: 0.1 },
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
  ],
  plots: [
    { key: 'mid', label: 'Mid', kind: 'line', color: '#d05ce3' },
    { key: 'upper', label: 'Upper', kind: 'line', color: '#d05ce3' },
    { key: 'lower', label: 'Lower', kind: 'line', color: '#d05ce3' },
  ],
  fills: [{ from: 'upper', to: 'lower', color: 'rgba(208, 92, 227, 0.07)' }],
  format: 'price',
  repaints: true,
  compute({ candles }, params) {
    const length = params.length as number;
    const deviation = params.deviation as number;
    const total = candles.length;
    const mid: Series = new Array<number | null>(total).fill(null);
    const upper: Series = [...mid];
    const lower: Series = [...mid];
    if (total < length) return { values: { mid, upper, lower } };

    const ys = source(candles, params.source as Source).slice(total - length);
    const meanX = (length - 1) / 2;
    const meanY = ys.reduce((sum, y) => sum + y, 0) / length;
    let covariance = 0;
    let varianceX = 0;
    for (let x = 0; x < length; x++) {
      covariance += (x - meanX) * (ys[x]! - meanY);
      varianceX += (x - meanX) ** 2;
    }
    const slope = varianceX === 0 ? 0 : covariance / varianceX;
    const intercept = meanY - slope * meanX;
    let squares = 0;
    for (let x = 0; x < length; x++) squares += (ys[x]! - (intercept + slope * x)) ** 2;
    const band = deviation * Math.sqrt(squares / length);
    for (let x = 0; x < length; x++) {
      const value = intercept + slope * x;
      const i = total - length + x;
      mid[i] = value;
      upper[i] = value + band;
      lower[i] = value - band;
    }
    return { values: { mid, upper, lower } };
  },
};
