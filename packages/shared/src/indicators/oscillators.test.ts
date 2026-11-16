import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Candle } from '../types';
import { computeIndicator, defaultParams, getIndicator, listIndicators, paramsLabel } from './registry';
import { divergenceMarks } from './divergence';
import { bars, bullishCloses, flat, fromCloses } from './testSeries';

const fixture = (name: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../../../fixtures/${name}`, import.meta.url)), 'utf8'));
const bar = (t: number, o: number, h: number, l: number, c: number, v = 10): Candle => ({ t, o, h, l, c, v });
const closes = (values: number[]): Candle[] => values.map((c, i) => bar(i * 60, values[i - 1] ?? c, Math.max(c, values[i - 1] ?? c), Math.min(c, values[i - 1] ?? c), c));
const run = (id: string, candles: Candle[], params = {}) => {
  const def = getIndicator(id)!;
  return computeIndicator(def, { candles }, { ...defaultParams(def), ...params }).values;
};
const finite = (values: (number | null)[]) => values.every((v) => v === null || Number.isFinite(v));

describe('rsi', () => {
  // The worked example from J. Welles Wilder, "New Concepts in Technical Trading Systems" (1978).
  const WILDER = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0, 46.03, 46.41, 46.22, 45.64];

  it('matches Wilder\'s published example', () => {
    const out = run('rsi', closes(WILDER)).rsi!;
    expect(out.slice(0, 14)).toEqual(new Array(14).fill(null));
    [70.46, 66.25, 66.48, 69.35, 66.29, 57.92].forEach((value, i) => expect(out[14 + i], `bar ${14 + i}`).toBeCloseTo(value, 1));
  });

  it('is 100 when there are no losses and 0 when there are no gains', () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    expect(run('rsi', closes(up)).rsi!.at(-1)).toBe(100);
    expect(run('rsi', closes([...up].reverse())).rsi!.at(-1)).toBe(0);
  });

  it('is 50, not NaN, on a price that does not move at all', () => {
    const out = run('rsi', closes(new Array(30).fill(5))).rsi!;
    expect(finite(out)).toBe(true);
    expect(out.at(-1)).toBe(50);
  });

  it('declares its guides and its own pane', () => {
    const def = getIndicator('rsi')!;
    expect(def.placement).toBe('pane');
    expect(def.guides?.map((g) => g.value)).toEqual([70, 30]);
    expect(def.format).toBe('number');
  });
});

describe('stochrsi', () => {
  it('stays between 0 and 100', () => {
    const candles = closes(Array.from({ length: 200 }, (_, i) => 100 + Math.sin(i / 5) * 10 + Math.cos(i / 17) * 4));
    const out = run('stochrsi', candles);
    for (const key of ['k', 'd']) {
      const values = out[key]!.filter((v): v is number => v !== null);
      expect(values.length).toBeGreaterThan(150);
      expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...values)).toBeLessThanOrEqual(100);
    }
  });

  it('starts once RSI, the stochastic window and both averages are filled', () => {
    const out = run('stochrsi', closes(Array.from({ length: 60 }, (_, i) => 100 + Math.sin(i) * 3)));
    // RSI from bar 14, stochastic from 27, %K (3) from 29, %D (3) from 31.
    expect(out.k!.findIndex((v) => v !== null)).toBe(29);
    expect(out.d!.findIndex((v) => v !== null)).toBe(31);
  });

  it('is 0, not NaN or Infinity, when RSI has no range', () => {
    const out = run('stochrsi', closes(new Array(60).fill(5)));
    expect(finite(out.k!)).toBe(true);
    expect(finite(out.d!)).toBe(true);
    expect(out.k!.at(-1)).toBe(0);
    expect(out.d!.at(-1)).toBe(0);
  });

  it('declares guides at 80 and 20', () => {
    expect(getIndicator('stochrsi')!.guides?.map((g) => g.value)).toEqual([80, 20]);
  });
});

describe('linreg', () => {
  it('has values only on the last `length` bars', () => {
    const out = run('linreg', closes(Array.from({ length: 30 }, (_, i) => 50 + Math.sin(i) * 2)), { length: 10 });
    expect(out.mid!.slice(0, 20)).toEqual(new Array(20).fill(null));
    expect(out.mid!.slice(20).every((v) => v !== null)).toBe(true);
  });

  it('lies on a perfect line with a zero-width channel', () => {
    const out = run('linreg', closes(Array.from({ length: 30 }, (_, i) => 10 + 2 * i)), { length: 10 });
    for (let i = 20; i < 30; i++) {
      expect(out.mid![i]).toBeCloseTo(10 + 2 * i, 9);
      expect(out.upper![i]).toBeCloseTo(10 + 2 * i, 9);
      expect(out.lower![i]).toBeCloseTo(10 + 2 * i, 9);
    }
  });

  it('puts the channel `deviation` residual standard deviations from the line', () => {
    // 21, 19, 19, 21 fits a flat line at 20 with residuals of +-1: their standard deviation is 1.
    const out = run('linreg', closes([5, 5, 21, 19, 19, 21]), { length: 4, deviation: 3 });
    expect(out.mid!.slice(2)).toEqual([20, 20, 20, 20]);
    expect(out.upper!.slice(2)).toEqual([23, 23, 23, 23]);
    expect(out.lower!.slice(2)).toEqual([17, 17, 17, 17]);
    expect(out.mid!.slice(0, 2)).toEqual([null, null]);
  });

  it('repaints, so charts redraw it whole when a bar is added', () => {
    expect(getIndicator('linreg')!.repaints).toBe(true);
    expect(getIndicator('linreg')!.fills).toEqual([expect.objectContaining({ from: 'upper', to: 'lower' })]);
  });
});

describe('accdist', () => {
  it('accumulates the close location value times volume', () => {
    const candles = [bar(0, 10, 12, 8, 12, 100), bar(60, 12, 12, 8, 8, 50), bar(120, 8, 12, 8, 11, 40)];
    // +1 * 100, then -1 * 50, then ((11-8) - (12-11)) / 4 * 40 = +20
    expect(run('accdist', candles).ad).toEqual([100, 50, 70]);
  });

  it('adds nothing for a bar whose high equals its low', () => {
    const candles = [bar(0, 10, 12, 8, 12, 100), bar(60, 9, 9, 9, 9, 500), bar(120, 9, 9, 9, 9, 0)];
    expect(run('accdist', candles).ad).toEqual([100, 100, 100]);
  });
});

describe('against an independent calculation (scripts/indicator-reference.py) on 1,000 recorded BTC bars', () => {
  const rows: any[][] = fixture('klines.BTCUSDT.1h.1000.json');
  const candles: Candle[] = rows.map((r) => bar(r[0] / 1000, Number(r[1]), Number(r[2]), Number(r[3]), Number(r[4]), Number(r[5])));
  const reference = fixture('indicators.BTCUSDT.1h.json');

  it('covers every plot of every built-in indicator except OI', () => {
    const plots = listIndicators().filter((d) => d.id !== 'oi').flatMap((d) => d.plots.map((p) => `${d.id}.${p.key}`));
    expect(Object.keys(reference.plots).sort()).toEqual(plots.sort());
    expect(reference.bars).toBe(candles.length);
  });

  it.each(Object.keys(reference.plots))('%s matches to 1e-6', (name) => {
    const [id, key] = name.split('.') as [string, string];
    const ours = run(id, candles)[key]!.slice(-50);
    const theirs: (number | null)[] = reference.plots[name];
    expect(ours).toHaveLength(50);
    theirs.forEach((value, i) => {
      if (value === null) return expect(ours[i], `${name}[${i}]`).toBeNull();
      const tolerance = Math.max(1e-9, Math.abs(value) * 1e-6);
      expect(Math.abs(ours[i]! - value), `${name}[${i}]: ${ours[i]} vs ${value}`).toBeLessThanOrEqual(tolerance);
    });
  });
});

describe('divergence marks', () => {
  const candles = fromCloses(bullishCloses());
  const marks = (id: string, params: Record<string, unknown> = {}, data = candles) => {
    const def = getIndicator(id)!;
    return computeIndicator(def, { candles: data }, { ...defaultParams(def), ...params } as any).marks ?? [];
  };

  it('rsi returns two marks for a bullish divergence: one on price, one on the rsi plot', () => {
    const out = marks('rsi');
    expect(out.map((m) => m.on)).toEqual(['price', 'rsi']);
    expect(out.map((m) => m.label?.text)).toEqual(['RSI Bull', 'Bull']);
    for (const m of out) {
      expect(m.from.i).toBe(39);
      expect(m.to.i).toBe(55);
      expect(m.label?.i).toBe(57);
      expect(m.tone).toBe('up');
      expect(m.dashed).toBeFalsy();
    }
    expect(out[0]!.from.value).toBe(candles[39]!.l);
    expect(out[0]!.to.value).toBe(candles[55]!.l);
    expect(out[0]!.id).toBe(`bull:${candles[39]!.t}:${candles[55]!.t}:price`);
    expect(out[1]!.id).toBe(`bull:${candles[39]!.t}:${candles[55]!.t}:rsi`);
  });

  it('stochrsi marks on the k plot with the Stoch RSI short name', () => {
    const out = marks('stochrsi');
    expect(out.map((m) => m.on)).toEqual(['price', 'k']);
    expect(out.map((m) => m.label?.text)).toEqual(['Stoch RSI Bull', 'Bull']);
  });

  it('labels name their source and kind, so labels on the same bar can be merged', () => {
    expect(marks('rsi').map((m) => [m.label?.source, m.label?.kind])).toEqual([
      ['RSI', 'Bull'],
      [undefined, 'Bull'],
    ]);
    expect(marks('stochrsi')[0]!.label).toMatchObject({ source: 'Stoch', kind: 'Bull' });
  });

  it('marks hidden divergences dashed with H labels', () => {
    // A higher low in price with a lower oscillator low: hidden bullish.
    const lows = bars(flat(30, 100, { 8: 90, 18: 95 }));
    const osc = flat(30, 50, { 8: 35, 18: 25 });
    const params = { ...defaultParams(getIndicator('rsi')!), divHidden: true };
    const out = divergenceMarks(lows, osc, 'rsi', 'RSI', params);
    expect(out.map((m) => m.label?.text)).toEqual(['RSI H Bull', 'H Bull']);
    expect(out.every((m) => m.dashed === true && m.tone === 'up')).toBe(true);
    expect(divergenceMarks(lows, osc, 'rsi', 'RSI', { ...params, divHidden: false })).toEqual([]);
  });

  it('returns no marks when div is off', () => {
    expect(marks('rsi', { div: false })).toEqual([]);
    expect(marks('stochrsi', { div: false })).toEqual([]);
  });

  it('params saved before this milestone compute with marks on', () => {
    expect(computeIndicator(getIndicator('rsi')!, { candles }, { length: 14, source: 'close' }).marks!.length).toBeGreaterThan(0);
    expect(computeIndicator(getIndicator('stochrsi')!, { candles }, { rsiLength: 14, stochLength: 14, k: 3, d: 3 }).marks!.length).toBeGreaterThan(0);
  });

  it('the legend label is unchanged', () => {
    expect(paramsLabel(getIndicator('rsi')!, defaultParams(getIndicator('rsi')!))).toBe('RSI 14');
    expect(paramsLabel(getIndicator('stochrsi')!, defaultParams(getIndicator('stochrsi')!))).toBe('Stoch RSI 14 14 3 3');
  });

  it('has the divergence inputs in order, grouped and out of the label', () => {
    const rsi = getIndicator('rsi')!;
    const div = rsi.inputs.slice(2);
    expect(div.map((i) => i.key)).toEqual(['div', 'divRight', 'divLeft', 'divMin', 'divMax', 'divHidden', 'divZone', 'divLow', 'divHigh']);
    expect(div.every((i) => i.group === 'Divergence' && i.inLabel === false)).toBe(true);
    expect(defaultParams(rsi)).toMatchObject({ div: true, divRight: 2, divLeft: 5, divMin: 5, divMax: 60, divHidden: false, divZone: false, divLow: 30, divHigh: 70 });
    expect(defaultParams(getIndicator('stochrsi')!)).toMatchObject({ divLow: 20, divHigh: 80 });
  });

  it('mark ids stay the same when a bar is appended', () => {
    const ids = marks('rsi').map((m) => m.id);
    const more = fromCloses([...bullishCloses(), bullishCloses().at(-1)! + 1]);
    expect(marks('rsi', {}, more).map((m) => m.id).slice(0, ids.length)).toEqual(ids);
  });

  it('divZone uses the thresholds from the params', () => {
    // Pivot a's RSI is about 5.5: inside the zone at the default 30, outside it at 5.
    expect(marks('rsi', { divZone: true })).toHaveLength(2);
    expect(marks('rsi', { divZone: true, divLow: 5 })).toEqual([]);
  });

  it('returns no marks and does not throw on 10 bars', () => {
    const few = candles.slice(0, 10);
    expect(marks('rsi', {}, few)).toEqual([]);
    expect(marks('stochrsi', {}, few)).toEqual([]);
  });
});
