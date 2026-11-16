import { describe, expect, it } from 'vitest';
import type { Candle } from '../types';
import { emaOf, rma, sma, source, stdev } from './math';
import { cleanParams, computeIndicator, defaultParams, getIndicator, listIndicators, paramsLabel } from './registry';
import type { IndicatorDef } from './types';

const bar = (t: number, o: number, h: number, l: number, c: number, v = 10): Candle => ({ t, o, h, l, c, v });
/** Bars whose close is the given value (open = previous close). */
const closes = (values: number[]): Candle[] => values.map((c, i) => bar(i * 60, values[i - 1] ?? c, Math.max(c, values[i - 1] ?? c), Math.min(c, values[i - 1] ?? c), c));
const run = (id: string, candles: Candle[], params = {}, oi?: (number | null)[]) => {
  const def = getIndicator(id)!;
  return computeIndicator(def, { candles, oi }, { ...defaultParams(def), ...params });
};
const close = (actual: (number | null)[], expected: (number | null)[], digits = 9) => {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, i) => {
    if (value === null) expect(actual[i], `index ${i}`).toBeNull();
    else expect(actual[i], `index ${i}`).toBeCloseTo(value, digits);
  });
};

describe('math', () => {
  it('sma is null until the window is full', () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
    expect(sma([1, 2], 3)).toEqual([null, null]);
  });

  it('sma and stdev skip windows that contain a missing value', () => {
    expect(sma([null, 2, 4, 6], 2)).toEqual([null, null, 3, 5]);
    expect(stdev([null, 2, 4, 6], 2)).toEqual([null, null, 1, 1]);
  });

  it('stdev is the population standard deviation', () => {
    close(stdev([1, 2, 3, 4, 5], 5), [null, null, null, null, Math.SQRT2]);
    expect(stdev([7, 7, 7], 3)[2]).toBe(0);
  });

  it('emaOf seeds with the simple average (the Milestone 1 EMA)', () => {
    expect(emaOf([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([null, null, 2, 3, 4, 5, 6]);
    close(emaOf([10, 11, 12, 13, 14, 15, 14, 13, 12, 11], 5), [null, null, null, null, 12, 13, 13.333333333333334, 13.222222222222223, 12.814814814814815, 12.209876543209877]);
    expect(emaOf([1, 2], 5)).toEqual([null, null]);
    expect(emaOf([], 5)).toEqual([]);
  });

  it('rma is Wilder smoothing seeded with the simple average, starting at the first value present', () => {
    // seed (2+4+6)/3 = 4, then (4*2 + 8)/3 = 5.3333, then (5.3333*2 + 2)/3 = 4.2222
    close(rma([null, 2, 4, 6, 8, 2], 3), [null, null, null, 4, 16 / 3, 38 / 9]);
  });

  it('source picks the price to work on', () => {
    const candles = [bar(0, 1, 9, 3, 5)];
    expect(source(candles, 'close')).toEqual([5]);
    expect(source(candles, 'open')).toEqual([1]);
    expect(source(candles, 'hl2')).toEqual([6]);
    expect(source(candles, 'hlc3')).toEqual([17 / 3]);
    expect(source(candles, 'ohlc4')).toEqual([4.5]);
  });
});

describe('registry', () => {
  it('lists the built-in definitions', () => {
    expect(listIndicators().map((d) => d.id)).toEqual(expect.arrayContaining(['volume', 'oi', 'ema', 'bb']));
    expect(getIndicator('nope')).toBeUndefined();
  });

  it('gives defaults and a short label with the parameters', () => {
    const bb = getIndicator('bb')!;
    expect(defaultParams(bb)).toEqual({ length: 20, mult: 2, source: 'close' });
    expect(paramsLabel(bb, defaultParams(bb))).toBe('BB 20 2');
    expect(paramsLabel(getIndicator('ema')!, { length: 200, source: 'hl2' })).toBe('EMA 200 hl2');
    expect(paramsLabel(getIndicator('volume')!, {})).toBe('Vol');
  });

  it('every definition returns one array per plot, as long as the candles', () => {
    const candles = closes(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i / 3) * 5));
    for (const def of listIndicators()) {
      const out = computeIndicator(def, { candles, oi: candles.map(() => 5) }, defaultParams(def));
      expect(Object.keys(out.values).sort(), def.id).toEqual(def.plots.map((p) => p.key).sort());
      for (const plot of def.plots) expect(out.values[plot.key], `${def.id}.${plot.key}`).toHaveLength(60);
    }
  });

  it('gives no values, and does not throw, when there are fewer bars than the warm-up', () => {
    const candles = closes([1, 2, 3]);
    for (const def of listIndicators()) {
      if (def.id === 'volume' || def.id === 'oi' || def.id === 'accdist') continue; // these have no warm-up
      const out = computeIndicator(def, { candles }, defaultParams(def));
      for (const plot of def.plots) expect(out.values[plot.key], `${def.id}.${plot.key}`).toEqual([null, null, null]);
    }
    for (const def of listIndicators()) expect(() => computeIndicator(def, { candles: [] }, defaultParams(def))).not.toThrow();
  });

  it('clamps parameters that are out of range or of the wrong type instead of throwing', () => {
    const candles = closes([1, 2, 3, 4, 5, 6]);
    const ema = getIndicator('ema')!;
    const sane = computeIndicator(ema, { candles }, { length: 1, source: 'close' }).values.ema;
    expect(computeIndicator(ema, { candles }, { length: 0, source: 'close' }).values.ema).toEqual(sane);
    expect(computeIndicator(ema, { candles }, { length: -5, source: 'close' }).values.ema).toEqual(sane);
    const byDefault = computeIndicator(ema, { candles }, defaultParams(ema)).values.ema;
    expect(computeIndicator(ema, { candles }, { length: 'abc', source: 42 } as any).values.ema).toEqual(byDefault);
    expect(computeIndicator(ema, { candles }, {}).values.ema).toEqual(byDefault);
    expect(computeIndicator(ema, { candles }, { length: 2.6, source: 'close' }).values.ema).toEqual(computeIndicator(ema, { candles }, { length: 3, source: 'close' }).values.ema);
  });

  const fake = (inputs: IndicatorDef['inputs']): IndicatorDef => ({
    id: 'x',
    name: 'X',
    short: 'X',
    placement: 'pane',
    inputs,
    plots: [],
    format: 'number',
    compute: () => ({ values: {} }),
  });

  it('paramsLabel leaves out inputs marked inLabel: false', () => {
    const def = fake([
      { key: 'length', label: 'Length', type: 'int', default: 14 },
      { key: 'right', label: 'Right', type: 'int', default: 2, inLabel: false, group: 'Divergence' },
    ]);
    expect(paramsLabel(def, defaultParams(def))).toBe('X 14');
  });

  it('cleanParams keeps a tf value that is in options and falls back to the default otherwise', () => {
    const def = fake([{ key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: ['1h', '4h', '1d'] }]);
    expect(cleanParams(def, { tf: '1h' })).toEqual({ tf: '1h' });
    for (const bad of ['1w', 5, undefined]) expect(cleanParams(def, { tf: bad } as any)).toEqual({ tf: '4h' });
  });

  it('paramsLabel does not print tf inputs', () => {
    const def = fake([
      { key: 'length', label: 'Length', type: 'int', default: 6 },
      { key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: ['1h', '4h'] },
    ]);
    expect(paramsLabel(def, { length: 6, tf: '1h' })).toBe('X 6');
  });
});

describe('volume', () => {
  it('is the bar volume, coloured by bar direction', () => {
    const candles = [bar(0, 1, 2, 1, 2, 30), bar(60, 2, 2, 1, 1, 20), bar(120, 1, 1, 1, 1, 5)];
    const out = run('volume', candles);
    expect(out.values.volume).toEqual([30, 20, 5]);
    expect(out.colors?.volume).toEqual(['up', 'down', 'up']);
  });
});

describe('oi', () => {
  it('passes the open-interest series through', () => {
    expect(run('oi', closes([1, 2, 3]), {}, [null, 10, 12]).values.oi).toEqual([null, 10, 12]);
  });

  it('has no values without open-interest data, or when the series is shorter than the candles', () => {
    expect(run('oi', closes([1, 2, 3])).values.oi).toEqual([null, null, null]);
    expect(run('oi', closes([1, 2, 3]), {}, [7]).values.oi).toEqual([7, null, null]);
    expect(getIndicator('oi')!.needs).toEqual(['oi']);
  });
});

describe('ema', () => {
  it('follows the chosen source', () => {
    const candles = closes([1, 2, 3, 4, 5, 6, 7]);
    expect(run('ema', candles, { length: 3 }).values.ema).toEqual([null, null, 2, 3, 4, 5, 6]);
    close(run('ema', candles, { length: 3, source: 'open' }).values.ema!, [null, null, 4 / 3, 13 / 6, 37 / 12, 97 / 24, 241 / 48]);
  });
});

describe('bb', () => {
  it('is the simple average plus and minus mult population standard deviations', () => {
    const out = run('bb', closes(Array.from({ length: 25 }, (_, i) => i + 1)));
    // Window 1..20: mean 10.5, population sd sqrt((20^2 - 1) / 12) = 5.766281297...
    const sd = Math.sqrt(399 / 12);
    expect(out.values.basis!.slice(0, 19)).toEqual(new Array(19).fill(null));
    expect(out.values.basis![19]).toBeCloseTo(10.5, 10);
    expect(out.values.upper![19]).toBeCloseTo(10.5 + 2 * sd, 10);
    expect(out.values.lower![19]).toBeCloseTo(10.5 - 2 * sd, 10);
    expect(out.values.upper![19]).toBeCloseTo(22.032563, 5);
    // Window 6..25: mean 15.5, same spread.
    expect(out.values.basis![24]).toBeCloseTo(15.5, 10);
    expect(out.values.lower![24]).toBeCloseTo(15.5 - 2 * sd, 10);
  });

  it('collapses to the price on a flat series', () => {
    const out = run('bb', closes(new Array(20).fill(7)));
    expect([out.values.basis![19], out.values.upper![19], out.values.lower![19]]).toEqual([7, 7, 7]);
  });

  it('declares the band shading and sits on the price pane', () => {
    const bb = getIndicator('bb')!;
    expect(bb.placement).toBe('overlay');
    expect(bb.format).toBe('price');
    expect(bb.fills).toEqual([expect.objectContaining({ from: 'upper', to: 'lower' })]);
  });
});
