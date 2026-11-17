import { describe, expect, it } from 'vitest';
import { DIVERGENCE_DEFAULTS, divKey, divergenceState, findDivergences, type DivergenceOpts } from './divergence';
import { rsiOf } from './rsi';
import { bars, flat, randomWalk } from './testSeries';

const OPTS: DivergenceOpts = { ...DIVERGENCE_DEFAULTS };
const N = 30;

/** Two lows at bars 8 and 18 (all other lows 100), with the oscillator 50 except where given. */
function twoLows(lowA: number, lowB: number, osc: Record<number, number | null>, n = N) {
  const candles = bars(flat(n, 100, { 8: lowA, 18: lowB }));
  const series: (number | null)[] = flat(n, 50);
  for (const [i, v] of Object.entries(osc)) series[Number(i)] = v;
  return { candles, osc: series };
}

/** Two highs at bars 8 and 18 (all other highs 100, lows 99). */
function twoHighs(highA: number, highB: number, osc: Record<number, number | null>, n = N) {
  const candles = bars(flat(n, 99, { 8: highA - 1, 18: highB - 1 }), flat(n, 100, { 8: highA, 18: highB }));
  const series: (number | null)[] = flat(n, 50);
  for (const [i, v] of Object.entries(osc)) series[Number(i)] = v;
  return { candles, osc: series };
}

describe('findDivergences', () => {
  it('has the spec defaults', () => {
    expect(DIVERGENCE_DEFAULTS).toEqual({ left: 5, right: 2, minBars: 5, maxBars: 60, hidden: false });
  });

  it('finds a bullish divergence: lower low in price, higher low in the oscillator', () => {
    const { candles, osc } = twoLows(90, 85, { 8: 25, 18: 35 });
    expect(findDivergences(candles, osc, OPTS)).toEqual([
      { kind: 'bull', a: { i: 8, price: 90, osc: 25 }, b: { i: 18, price: 85, osc: 35 }, confirmedAt: 20 },
    ]);
  });

  it('finds a bearish divergence: higher high in price, lower high in the oscillator', () => {
    const { candles, osc } = twoHighs(110, 115, { 8: 75, 18: 65 });
    expect(findDivergences(candles, osc, OPTS)).toEqual([
      { kind: 'bear', a: { i: 8, price: 110, osc: 75 }, b: { i: 18, price: 115, osc: 65 }, confirmedAt: 20 },
    ]);
  });

  it('finds hidden kinds only when hidden is on', () => {
    const low = twoLows(90, 95, { 8: 35, 18: 25 });
    expect(findDivergences(low.candles, low.osc, OPTS)).toEqual([]);
    expect(findDivergences(low.candles, low.osc, { ...OPTS, hidden: true }).map((d) => d.kind)).toEqual(['hiddenBull']);
    const high = twoHighs(115, 110, { 8: 65, 18: 75 });
    expect(findDivergences(high.candles, high.osc, OPTS)).toEqual([]);
    expect(findDivergences(high.candles, high.osc, { ...OPTS, hidden: true }).map((d) => d.kind)).toEqual(['hiddenBear']);
  });

  it('gives nothing for equal lows or equal oscillator values', () => {
    const pinned = twoLows(90, 85, { 8: 0, 18: 0 }); // Stoch RSI pinned at 0 on both pivots
    expect(findDivergences(pinned.candles, pinned.osc, { ...OPTS, hidden: true })).toEqual([]);
    const sameLow = twoLows(90, 90, { 8: 25, 18: 35 });
    expect(findDivergences(sameLow.candles, sameLow.osc, { ...OPTS, hidden: true })).toEqual([]);
  });

  it('ignores pivots closer than minBars or further than maxBars', () => {
    const close = bars(flat(N, 100, { 8: 90, 11: 85 }));
    const closeOsc = flat(N, 50, { 8: 25, 11: 35 });
    expect(findDivergences(close, closeOsc, OPTS)).toEqual([]);
    expect(findDivergences(close, closeOsc, { ...OPTS, minBars: 3 })).toHaveLength(1);

    const far = bars(flat(90, 100, { 8: 90, 78: 85 }));
    const farOsc = flat(90, 50, { 8: 25, 78: 35 });
    expect(findDivergences(far, farOsc, OPTS)).toEqual([]);
    expect(findDivergences(far, farOsc, { ...OPTS, maxBars: 70 })).toHaveLength(1);
  });

  it('compares only with the nearest earlier pivot', () => {
    // 18 against 8 is bullish; 28 against 18 is not, although 28 against 8 would be.
    const candles = bars(flat(40, 100, { 8: 90, 18: 88, 28: 85 }));
    const osc = flat(40, 50, { 8: 25, 18: 40, 28: 30 });
    expect(findDivergences(candles, osc, OPTS).map((d) => [d.a.i, d.b.i])).toEqual([[8, 18]]);
  });

  it('reads the oscillator within one bar of the pivot', () => {
    // At bar 8 itself the oscillator is 40 (above 35, so no divergence); one bar later it is 25.
    const { candles, osc } = twoLows(90, 85, { 8: 40, 9: 25, 18: 35 });
    const found = findDivergences(candles, osc, OPTS);
    expect(found).toHaveLength(1);
    expect(found[0]!.a.osc).toBe(25);
  });

  it('skips a pivot whose oscillator values are null', () => {
    const { candles, osc } = twoLows(90, 85, { 7: null, 8: null, 9: null, 18: 35 });
    expect(findDivergences(candles, osc, { ...OPTS, hidden: true })).toEqual([]);
  });

  it('takes the earliest bar when lows tie inside the window', () => {
    const candles = bars(flat(N, 100, { 8: 90, 9: 90, 18: 85 }));
    const osc = flat(N, 50, { 8: 25, 18: 35 });
    const found = findDivergences(candles, osc, OPTS);
    expect(found).toHaveLength(1);
    expect(found[0]!.a.i).toBe(8);
  });

  it('never uses the last bar: a pivot is confirmed only when right bars after it have closed', () => {
    // Bar 18 needs bars 19 and 20 closed; with 21 bars, bar 20 is the forming one.
    const short = twoLows(90, 85, { 8: 25, 18: 35 }, 21);
    expect(findDivergences(short.candles, short.osc, OPTS)).toEqual([]);
    const longer = twoLows(90, 85, { 8: 25, 18: 35 }, 22);
    expect(findDivergences(longer.candles, longer.osc, OPTS)).toHaveLength(1);
  });

  it('does not let the forming bar change earlier results', () => {
    const { candles, osc } = twoLows(90, 85, { 8: 25, 18: 35 });
    const expected = findDivergences(candles, osc, OPTS);
    for (const low of [1, 84, 85, 90, 1000]) {
      const changed = candles.map((c, i) => (i === candles.length - 1 ? { ...c, l: low, h: Math.max(c.h, low), o: low, c: low } : c));
      const changedOsc = [...osc.slice(0, -1), low % 100];
      expect(findDivergences(changed, changedOsc, OPTS)).toEqual(expected);
    }
  });

  it('only from extreme zone: bullish needs pivot a below low, bearish needs pivot a above high, hidden unaffected', () => {
    const zone = { low: 30, high: 70 };
    const bullIn = twoLows(90, 85, { 8: 25, 18: 35 });
    const bullOut = twoLows(90, 85, { 8: 32, 18: 45 });
    expect(findDivergences(bullIn.candles, bullIn.osc, { ...OPTS, zone })).toHaveLength(1);
    expect(findDivergences(bullOut.candles, bullOut.osc, { ...OPTS, zone })).toEqual([]);
    expect(findDivergences(bullOut.candles, bullOut.osc, OPTS)).toHaveLength(1);

    const bearIn = twoHighs(110, 115, { 8: 75, 18: 65 });
    const bearOut = twoHighs(110, 115, { 8: 68, 18: 60 });
    expect(findDivergences(bearIn.candles, bearIn.osc, { ...OPTS, zone })).toHaveLength(1);
    expect(findDivergences(bearOut.candles, bearOut.osc, { ...OPTS, zone })).toEqual([]);

    const hiddenBull = twoLows(90, 95, { 8: 50, 18: 40 });
    expect(findDivergences(hiddenBull.candles, hiddenBull.osc, { ...OPTS, hidden: true, zone }).map((d) => d.kind)).toEqual(['hiddenBull']);
    const hiddenBear = twoHighs(115, 110, { 8: 50, 18: 60 });
    expect(findDivergences(hiddenBear.candles, hiddenBear.osc, { ...OPTS, hidden: true, zone }).map((d) => d.kind)).toEqual(['hiddenBear']);
  });

  it('returns [] for empty input and for fewer bars than left + right + 2', () => {
    expect(findDivergences([], [], OPTS)).toEqual([]);
    const candles = bars(flat(8, 100, { 5: 90 }));
    expect(findDivergences(candles, flat(8, 50), { ...OPTS, hidden: true })).toEqual([]);
  });

  it('never changes or removes a result when bars are appended', () => {
    const candles = randomWalk(400, 7);
    const closes = candles.map((c) => c.c);
    let previous = findDivergences(candles.slice(0, 100), rsiOf(closes.slice(0, 100), 14), OPTS);
    for (let n = 101; n <= 400; n++) {
      const next = findDivergences(candles.slice(0, n), rsiOf(closes.slice(0, n), 14), OPTS);
      expect(next.slice(0, previous.length), `bars ${n}`).toEqual(previous);
      previous = next;
    }
    expect(previous.length).toBeGreaterThan(3);
  });
});

describe('divergenceState', () => {
  it('fresh while younger than `fresh` closed bars, then none', () => {
    // Confirmed at bar 20; with 30 bars the last closed one is 28, so it is 8 bars old.
    const { candles, osc } = twoLows(90, 85, { 8: 25, 18: 35 });
    const state = divergenceState(candles, osc, OPTS, 12);
    expect(state).toMatchObject({ status: 'fresh', age: 8 });
    expect(state.div?.kind).toBe('bull');
    expect(divergenceState(candles, osc, OPTS, 8)).toEqual({ status: 'none' });
  });

  it('cancelled by a later close below a hidden bullish pivot', () => {
    const { candles, osc } = twoLows(90, 95, { 8: 35, 18: 25 });
    expect(divergenceState(candles, osc, { ...OPTS, hidden: true }, 12).status).toBe('fresh');
    // Bar 25 closes at 94.5, below the second pivot's low of 95; its own low pairs with nothing.
    candles[25] = { ...candles[25]!, o: 94.5, h: 95, l: 94, c: 94.5 };
    osc[24] = 20;
    osc[25] = 20;
    osc[26] = 20;
    const state = divergenceState(candles, osc, { ...OPTS, hidden: true }, 12);
    expect(state).toMatchObject({ status: 'cancelled', div: { kind: 'hiddenBull' } });
  });

  it('`kinds` picks an older bull over a newer bear', () => {
    const lows = flat(N, 100, { 8: 90, 18: 85 });
    const highs = lows.map((l) => l + 1);
    highs[15] = 110;
    highs[25] = 115;
    const candles = bars(lows, highs);
    const osc: (number | null)[] = flat(N, 50, { 8: 25, 18: 35, 15: 75, 25: 65 });
    expect(divergenceState(candles, osc, OPTS, 12).div?.kind).toBe('bear');
    const bull = divergenceState(candles, osc, OPTS, 12, ['bull']);
    expect(bull).toMatchObject({ status: 'fresh', age: 8, div: { kind: 'bull' } });
  });

  it('none when nothing is found', () => {
    expect(divergenceState(bars(flat(N, 100)), flat(N, 50), OPTS, 12)).toEqual({ status: 'none' });
  });
});

describe('divKey', () => {
  it('names the kind and the open times of both pivots, stable when a forming bar is added', () => {
    const { candles, osc } = twoLows(90, 85, { 8: 25, 18: 35 });
    const div = findDivergences(candles, osc, OPTS)[0]!;
    expect(divKey(div, candles)).toBe(`bull:${8 * 3600}:${18 * 3600}`);
    const more = [...candles, { ...candles[0]!, t: 30 * 3600 }];
    const again = findDivergences(more, [...osc, 50], OPTS)[0]!;
    expect(divKey(again, more)).toBe(divKey(div, candles));
  });
});
