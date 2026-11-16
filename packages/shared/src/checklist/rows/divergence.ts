import { findDivergences, type DivergenceOpts } from '../../indicators/divergence';
import type { Series } from '../../indicators/math';
import { rsiOf } from '../../indicators/rsi';
import { stochK } from '../../indicators/stochrsi';
import type { InputSpec } from '../../indicators/types';
import { timeframeLabel, type TimeframeId } from '../../timeframes';
import type { Candle } from '../../types';
import { missing } from '../missing';
import type { CheckDef } from '../types';
import { ALL_TIMEFRAMES } from './trend';

/** Closed bars a divergence row needs: the oscillator's warm-up plus room for two pivots. */
const MIN_CLOSED = 60;

function inputs(low: number, high: number): InputSpec[] {
  return [
    { key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: ALL_TIMEFRAMES },
    { key: 'fresh', label: 'Counts for (bars)', type: 'int', default: 12, min: 1, max: 200 },
    { key: 'right', label: 'Confirm after (bars)', type: 'int', default: 2, min: 1, max: 10 },
    { key: 'left', label: 'Bars before pivot', type: 'int', default: 5, min: 1, max: 50 },
    { key: 'min', label: 'Min bars between pivots', type: 'int', default: 5, min: 1, max: 200 },
    { key: 'max', label: 'Max bars between pivots', type: 'int', default: 60, min: 2, max: 500 },
    { key: 'zone', label: 'Only from extreme zone', type: 'bool', default: false },
    { key: 'low', label: 'Oversold below', type: 'float', default: low, min: 0, max: 100 },
    { key: 'high', label: 'Overbought above', type: 'float', default: high, min: 0, max: 100 },
  ];
}

const ago = (bars: number) => (bars === 0 ? 'this bar' : bars === 1 ? '1 bar ago' : `${bars} bars ago`);

/**
 * The newest regular divergence on the row's timeframe, if it was confirmed within `fresh` bars and
 * no close since its second pivot went beyond it. Its own parameters, separate from any pane's RSI.
 */
function divergenceRow(id: string, name: string, short: string, low: number, high: number, oscOf: (candles: Candle[]) => Series): CheckDef {
  return {
    id,
    name,
    role: 'direction',
    voteGroup: (params) => `div:${params.tf as string}`,
    inputs: inputs(low, high),
    label: (params) => `${short} div ${timeframeLabel(params.tf as TimeframeId)}`,
    needs: (params) => [{ kind: 'candles', tf: params.tf as TimeframeId }],
    evaluate(data, params) {
      const tf = params.tf as TimeframeId;
      const absent = missing(data, { kind: 'candles', tf });
      if (absent) return absent;
      const candles = data.candles[tf]!;
      if (candles.length - 1 < MIN_CLOSED) return { lean: 'na', text: 'n/a · not enough history' };
      const fresh = params.fresh as number;
      const right = params.right as number;
      const zone = params.zone === true;
      const opts: DivergenceOpts = {
        left: params.left as number,
        right,
        minBars: params.min as number,
        maxBars: params.max as number,
        hidden: false,
        ...(zone ? { zone: { low: params.low as number, high: params.high as number } } : {}),
      };
      let suffix = '';
      if (right !== 2) suffix += ` · confirm ${right}`;
      if (zone) suffix += ` · zone ${params.low}/${params.high}`;

      const newest = findDivergences(candles, oscOf(candles), opts).at(-1);
      const lastClosed = candles.length - 2;
      if (newest) {
        const age = lastClosed - newest.confirmedAt;
        const bull = newest.kind === 'bull';
        const after = candles.slice(newest.b.i + 1, lastClosed + 1);
        const broken = after.some((c) => (bull ? c.c < newest.b.price : c.c > newest.b.price));
        if (age < fresh && !broken) return { lean: bull ? 'long' : 'short', text: `${bull ? 'bullish' : 'bearish'} · confirmed ${ago(age)}${suffix}` };
        if (age < fresh) return { lean: 'neutral', text: `${bull ? 'bullish' : 'bearish'} cancelled · a close ${bull ? 'below' : 'above'} its pivot${suffix}` };
      }
      return { lean: 'neutral', text: `none in the last ${fresh} bars${suffix}` };
    },
  };
}

/** RSI 14 of the closes, the definition's defaults. */
export const rsiDiv = divergenceRow('rsiDiv', 'RSI divergence', 'RSI', 30, 70, (candles) => rsiOf(candles.map((c) => c.c), 14));
/** Stoch RSI %K with the definition's defaults (14 / 14 / 3). */
export const stochDiv = divergenceRow('stochDiv', 'Stoch RSI divergence', 'Stoch', 20, 80, (candles) => stochK(candles, 14, 14, 3));
