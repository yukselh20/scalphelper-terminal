import { describe, expect, it } from 'vitest';
import { DIVERGENCE_DEFAULTS, findDivergences } from '../indicators/divergence';
import { emaOf } from '../indicators/math';
import { cleanParams } from '../indicators/registry';
import { rsiOf } from '../indicators/rsi';
import { bullishCloses, fromCloses, randomWalk } from '../indicators/testSeries';
import { timeframeMs, type TimeframeId } from '../timeframes';
import type { Candle } from '../types';
import { defaultChecklist, evaluateChecklist, getCheck } from './registry';
import { scaledThreshold } from './rows/priceOi';
import { checkData, ratioSeries, symbolInfo, watchRow } from './testData';
import type { CheckData } from './types';

const evaluate = (defId: string, data: CheckData, params = {}) => {
  const def = getCheck(defId)!;
  return def.evaluate(data, cleanParams(def, params));
};
/** `count` closed bars of volume `v`, then one closed bar of volume `last`, then the forming bar. */
const volumes = (count: number, v: number, last: number, forming = 999): Candle[] =>
  [...new Array(count).fill(v), last, forming].map((vol, i) => ({ t: i * 14400, o: 1, h: 1, l: 1, c: 1, v: vol }));

describe('volume', () => {
  it('volume: text has the 24h volume, the rank and the 4h bar against its 20-bar average, and never leans', () => {
    const data = checkData({ row: watchRow(), rank: { position: 9, of: 380 }, candles: { '4h': volumes(20, 10, 18) } });
    expect(evaluate('volume', data)).toEqual({ lean: 'neutral', text: '$412M 24h · #9 of 380 · 4h bar 1.8× avg' });
    expect(evaluate('volume', { ...data, rank: null }).text).toBe('$412M 24h · 4h bar 1.8× avg');
    expect(evaluate('volume', { ...data, candles: { '4h': volumes(19, 10, 18) } }).text).toBe('$412M 24h · #9 of 380');
    expect(evaluate('volume', { ...data, candles: {} }).text).toBe('$412M 24h · #9 of 380');
    expect(getCheck('volume')!.role).toBe('condition');
  });

  it('volume: the forming bar is not the "last bar"', () => {
    const data = checkData({ row: watchRow(), candles: { '4h': volumes(20, 10, 5, 1_000_000) } });
    expect(evaluate('volume', data).text).toBe('$412M 24h · 4h bar 0.5× avg');
  });

  it('volume: n/a while the watchlist row is missing', () => {
    expect(evaluate('volume', checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it('volume needs the row and 4h candles', () => {
    expect(getCheck('volume')!.needs({ avgBars: 20 })).toEqual([{ kind: 'row' }, { kind: 'candles', tf: '4h' }]);
  });
});

describe('funding', () => {
  const at = (fundingRate: number | null, hours = 8) => checkData({ row: watchRow({ fundingRate }), symbol: symbolInfo({ fundingIntervalHours: hours }) });

  it('funding: -0.02 or lower leans long, 0.05 or higher leans short, between is neutral', () => {
    expect(evaluate('funding', at(-0.02))).toEqual({ lean: 'long', text: '−0.020 % / 8h · shorts pay' });
    expect(evaluate('funding', at(-0.031))).toEqual({ lean: 'long', text: '−0.031 % / 8h · shorts pay' });
    expect(evaluate('funding', at(0.05))).toEqual({ lean: 'short', text: '0.050 % / 8h · longs pay' });
    expect(evaluate('funding', at(0.01))).toEqual({ lean: 'neutral', text: '0.010 % / 8h' });
    expect(evaluate('funding', at(-0.019)).lean).toBe('neutral');
  });

  it('funding: thresholds are inputs', () => {
    expect(evaluate('funding', at(0.03), { shortAt: 0.03 }).lean).toBe('short');
    expect(evaluate('funding', at(-0.01), { longAt: -0.01 }).lean).toBe('long');
  });

  it('funding: another interval shows the native rate first, then the 8 h figure the lean is read from', () => {
    expect(evaluate('funding', at(-0.012, 4))).toEqual({ lean: 'long', text: '−0.012 % / 4h (−0.024 % / 8h) · shorts pay' });
    expect(evaluate('funding', at(-0.165, 1))).toEqual({ lean: 'long', text: '−0.165 % / 1h (−1.320 % / 8h) · shorts pay' });
    expect(evaluate('funding', at(0.001, 4))).toEqual({ lean: 'neutral', text: '0.001 % / 4h (0.002 % / 8h)' });
    expect(evaluate('funding', at(0.02, 1)).lean).toBe('short');
  });

  it('funding: null rate is n/a', () => {
    expect(evaluate('funding', at(null))).toEqual({ lean: 'na', text: 'n/a · no funding rate' });
    expect(evaluate('funding', checkData({ row: watchRow() }))).toEqual({ lean: 'na', text: 'n/a · no funding rate' });
    expect(evaluate('funding', checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });
});

describe('trend', () => {
  const rising = Array.from({ length: 80 }, (_, i) => 100 + i);
  const falling = Array.from({ length: 80 }, (_, i) => 200 - i);
  const withForming = (closes: number[], forming: number) => [...fromCloses(closes), { t: closes.length * 3600, o: closes.at(-1)!, h: forming, l: forming, c: forming, v: 1 }];

  it("trend: above EMA 50 leans long, below short, with the last closed candle's colour", () => {
    expect(evaluate('trend', checkData({ candles: { '4h': withForming(rising, 180) } }), { tf: '4h' })).toEqual({ lean: 'long', text: 'above EMA 50 · last candle green' });
    expect(evaluate('trend', checkData({ candles: { '1d': withForming(falling, 120) } }), { tf: '1d' })).toEqual({ lean: 'short', text: 'below EMA 50 · last candle red' });
    expect(getCheck('trend')!.label({ tf: '1d', length: 50 })).toBe('Trend D');
    expect(getCheck('trend')!.needs({ tf: '1d', length: 50 })).toEqual([{ kind: 'candles', tf: '1d' }]);
  });

  it('trend: names a flat last candle and the EMA length it used', () => {
    const closes = [...rising.slice(0, -1), rising.at(-2)!];
    expect(evaluate('trend', checkData({ candles: { '4h': withForming(closes, 1) } }), { tf: '4h', length: 20 }).text).toBe('above EMA 20 · last candle flat');
  });

  it('trend: 40 bars is n/a · not enough history; empty candles is n/a', () => {
    expect(evaluate('trend', checkData({ candles: { '4h': fromCloses(rising.slice(0, 40)) } }), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
    expect(evaluate('trend', checkData({ candles: { '4h': [] } }), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
    expect(evaluate('trend', checkData(), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it('trend: uses the bar before the forming one', () => {
    // The forming bar crashes far below the EMA and is red; the last closed bar is above and green.
    expect(evaluate('trend', checkData({ candles: { '4h': withForming(rising, 1) } }), { tf: '4h' })).toEqual({ lean: 'long', text: 'above EMA 50 · last candle green' });
  });
});

describe('priceOi', () => {
  /** Eight bars of `tf` (the last forming): price and OI move by the given percent from bar 0 to bar 6. */
  const window = (pricePct: number, oiPct: number, tf: TimeframeId = '4h', drop: number[] = []) => {
    const sec = timeframeMs(tf) / 1000;
    const closes = [100, 100, 100, 100, 100, 100, 100 * (1 + pricePct / 100), 50];
    const candles = closes.map((c, i) => ({ t: i * sec, o: c, h: c, l: c, c, v: 1 }));
    const oi = candles
      .slice(0, -1)
      .map((c, i) => ({ t: c.t, oi: i === 6 ? 1000 * (1 + oiPct / 100) : 1000 }))
      .filter((_, i) => !drop.includes(i));
    return checkData({ candles: { [tf]: candles }, oi: { [tf]: oi } });
  };

  it('scaledThreshold: 1 % at 4h is 0.5 % at 1h and about 2.45 % at 1d', () => {
    expect(scaledThreshold(1, '4h')).toBe(1);
    expect(scaledThreshold(1, '1h')).toBeCloseTo(0.5, 10);
    expect(scaledThreshold(1, '1d')).toBeCloseTo(2.449, 3);
    expect(scaledThreshold(2, '5m')).toBeCloseTo(0.289, 3);
  });

  it('priceOi: the four readings and flat, with the thresholds in the text', () => {
    expect(evaluate('priceOi', window(-3.2, 6.1))).toEqual({ lean: 'neutral', text: 'price −3.2 %, OI +6.1 % · new shorts opening (±1 % / ±2 %)' });
    expect(evaluate('priceOi', window(2, 3)).text).toBe('price +2.0 %, OI +3.0 % · new longs opening (±1 % / ±2 %)');
    expect(evaluate('priceOi', window(2, -3)).text).toBe('price +2.0 %, OI −3.0 % · shorts closing (±1 % / ±2 %)');
    expect(evaluate('priceOi', window(-2, -3)).text).toBe('price −2.0 %, OI −3.0 % · longs closing (±1 % / ±2 %)');
    expect(evaluate('priceOi', window(0.5, 3)).text).toBe('price +0.5 %, OI +3.0 % · flat (±1 % / ±2 %)');
    expect(evaluate('priceOi', window(2, 1)).text).toBe('price +2.0 %, OI +1.0 % · flat (±1 % / ±2 %)');
    expect(getCheck('priceOi')!.role).toBe('condition');
  });

  it('priceOi: needs follow tf', () => {
    const def = getCheck('priceOi')!;
    expect(def.needs(cleanParams(def, { tf: '1h' }))).toEqual([{ kind: 'candles', tf: '1h' }, { kind: 'oi', tf: '1h' }]);
    expect(def.label(cleanParams(def, { tf: '1d' }))).toBe('Price / OI D');
    expect(cleanParams(def, { tf: '1w' }).tf).toBe('4h');
  });

  it('priceOi at 1h uses 0.5 % and 1 %', () => {
    expect(evaluate('priceOi', window(0.7, 1.5, '1h'), { tf: '1h' }).text).toBe('price +0.7 %, OI +1.5 % · new longs opening (±0.5 % / ±1 %)');
    expect(evaluate('priceOi', window(0.7, 1.5, '4h'), { tf: '4h' }).text).toBe('price +0.7 %, OI +1.5 % · flat (±1 % / ±2 %)');
    expect(evaluate('priceOi', window(3, 5, '1d'), { tf: '1d' }).text).toBe('price +3.0 %, OI +5.0 % · new longs opening (±2.45 % / ±4.9 %)');
  });

  it('priceOi: a missing OI point at either end is n/a, not a neighbouring bar', () => {
    expect(evaluate('priceOi', window(-3.2, 6.1, '4h', [0]))).toEqual({ lean: 'na', text: 'n/a · no OI for this window' });
  });

  it('priceOi: a missing OI point for the bar that just closed is "waiting for OI", or the reason when one is known', () => {
    expect(evaluate('priceOi', window(-3.2, 6.1, '4h', [6]))).toEqual({ lean: 'na', text: 'n/a · waiting for OI' });
    const data = window(-3.2, 6.1, '4h', [6]);
    expect(evaluate('priceOi', { ...data, reasons: { 'oi:4h': 'no OI for this window' } })).toEqual({ lean: 'na', text: 'n/a · no OI for this window' });
  });

  it('priceOi: reason from data.reasons is shown when OI is absent', () => {
    const data = window(1, 1);
    expect(evaluate('priceOi', { ...data, oi: {}, reasons: { 'oi:4h': 'waiting for Binance limit' } })).toEqual({ lean: 'na', text: 'n/a · waiting for Binance limit' });
  });

  it('priceOi: fewer than bars + 2 candles is not enough history', () => {
    const data = window(1, 1);
    expect(evaluate('priceOi', { ...data, candles: { '4h': data.candles['4h']!.slice(1) } })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
  });

  it('priceOi never leans', () => {
    const moves: [number, number][] = [[5, 5], [-5, 5], [5, -5], [-5, -5], [0, 0]];
    for (const [p, o] of moves) expect(evaluate('priceOi', window(p, o)).lean).toBe('neutral');
  });
});

describe('divergence rows', () => {
  // Ten flat bars, then the bullish series: pivots at 49 and 65, confirmed at 67, for both RSI and
  // %K. With 72 candles the last closed bar is 70.
  const BULL = [...new Array<number>(10).fill(bullishCloses()[0]!), ...bullishCloses()].slice(0, 72);
  const at4h = (closes: number[]) => checkData({ candles: { '4h': fromCloses(closes) } });

  it('rsiDiv: a bullish divergence confirmed 3 bars ago leans long', () => {
    expect(evaluate('rsiDiv', at4h(BULL), { tf: '4h' })).toEqual({ lean: 'long', text: 'bullish · confirmed 3 bars ago' });
    expect(evaluate('rsiDiv', at4h(BULL.slice(0, 70)), { tf: '4h' }).text).toBe('bullish · confirmed 1 bar ago');
    expect(evaluate('rsiDiv', at4h(BULL.slice(0, 69)), { tf: '4h' }).text).toBe('bullish · confirmed this bar');
    expect(getCheck('rsiDiv')!.label({ tf: '4h' })).toBe('RSI div 4h');
    expect(getCheck('stochDiv')!.label({ tf: '1d' })).toBe('Stoch div D');
  });

  it('rsiDiv: older than fresh is neutral', () => {
    expect(evaluate('rsiDiv', at4h(BULL), { tf: '4h', fresh: 3 })).toEqual({ lean: 'neutral', text: 'none in the last 3 bars' });
    expect(evaluate('rsiDiv', at4h(BULL), { tf: '4h', fresh: 4 }).lean).toBe('long');
  });

  it('rsiDiv: a close below the second pivot cancels a bullish divergence', () => {
    const closes = [...BULL];
    closes[69] = 70; // below the pivot low of bar 65
    expect(evaluate('rsiDiv', at4h(closes), { tf: '4h' })).toEqual({ lean: 'neutral', text: 'bullish cancelled · a close below its pivot' });
  });

  it('a row whose data is held but whose last refresh failed says so', () => {
    const data = { ...at4h(BULL), reasons: { 'candles:4h': 'no data' } };
    const { rows } = evaluateChecklist([{ id: 'a', defId: 'rsiDiv', params: { tf: '4h' } }], data);
    expect(rows[0]!.result).toEqual({ lean: 'long', text: 'bullish · confirmed 3 bars ago · not updated (no data)' });
  });

  it('rsiDiv: hidden divergences never count', () => {
    // Seed 34: a hidden bullish divergence confirmed 2 bars ago, still standing; the newest regular one is 65 bars old.
    const candles = randomWalk(120, 34);
    const osc = rsiOf(candles.map((c) => c.c), 14);
    const hidden = findDivergences(candles, osc, { ...DIVERGENCE_DEFAULTS, hidden: true }).at(-1)!;
    expect(hidden.kind).toBe('hiddenBull');
    expect(candles.slice(hidden.b.i + 1, -1).every((c) => c.c >= hidden.b.price)).toBe(true);
    expect(evaluate('rsiDiv', checkData({ candles: { '4h': candles } }), { tf: '4h' })).toEqual({ lean: 'neutral', text: 'none in the last 12 bars' });
  });

  it('rsiDiv and stochDiv share the vote group div:<tf>', () => {
    expect(getCheck('rsiDiv')!.voteGroup!({ tf: '4h' })).toBe('div:4h');
    expect(getCheck('stochDiv')!.voteGroup!({ tf: '4h' })).toBe('div:4h');
    expect(getCheck('rsiDiv')!.voteGroup!({ tf: '1d' })).toBe('div:1d');
    for (const id of ['volume', 'funding', 'trend', 'priceOi']) expect(getCheck(id)!.voteGroup).toBeUndefined();
  });

  it('evaluateChecklist copies the vote group to the evaluated row', () => {
    const { rows } = evaluateChecklist([{ id: 'a', defId: 'rsiDiv', params: { tf: '1d' } }, { id: 'b', defId: 'funding', params: {} }], checkData());
    expect(rows[0]!.voteGroup).toBe('div:1d');
    expect(rows[1]).not.toHaveProperty('voteGroup');
  });

  it('default rows: bullish RSI and Stoch divergence on 4h with everything else neutral gives one long vote and no lean', () => {
    // The last closed 4h close is set to the EMA 50 before it, so Trend 4h is exactly neutral.
    const closes = [...BULL];
    closes[70] = emaOf(closes.slice(0, 70), 50)[69]!;
    const data = checkData({
      candles: { '4h': fromCloses(closes), '1d': fromCloses(new Array(80).fill(100)) },
      row: watchRow({ fundingRate: 0.01 }),
      symbol: symbolInfo(),
    });
    const { rows, lean } = evaluateChecklist(defaultChecklist(), data);
    expect(rows.map((r) => [r.label, r.result.lean])).toEqual([
      ['Volume', 'neutral'],
      ['Funding', 'neutral'],
      ['Price / OI 4h', 'na'],
      ['Trend 4h', 'neutral'],
      ['Trend D', 'neutral'],
      ['RSI div 4h', 'long'],
      ['RSI div D', 'neutral'],
      ['Stoch div 4h', 'long'],
      ['Stoch div D', 'neutral'],
    ]);
    expect(lean).toEqual({ lean: 'mixed', long: 1, short: 0, neutral: 4 });
  });

  it('stochDiv uses %K and the 20 / 80 thresholds when zone is on', () => {
    // Pivot a's %K is 0, below 20; its RSI is about 4.8.
    expect(evaluate('stochDiv', at4h(BULL), { tf: '4h' })).toEqual({ lean: 'long', text: 'bullish · confirmed 3 bars ago' });
    expect(evaluate('stochDiv', at4h(BULL), { tf: '4h', zone: true })).toEqual({ lean: 'long', text: 'bullish · confirmed 3 bars ago · zone 20/80' });
    expect(evaluate('stochDiv', at4h(BULL), { tf: '4h', zone: true, low: 0 })).toEqual({ lean: 'neutral', text: 'none in the last 12 bars · zone 0/80' });
    expect(evaluate('rsiDiv', at4h(BULL), { tf: '4h', zone: true, low: 4 }).lean).toBe('neutral');
    expect(evaluate('rsiDiv', at4h(BULL), { tf: '4h', zone: true }).text).toBe('bullish · confirmed 3 bars ago · zone 30/70');
  });

  it('names a confirm count other than 2', () => {
    // With one confirming bar the end of the second drop (bar 63, before a one-bar pause) is the pivot.
    expect(evaluate('rsiDiv', at4h(BULL), { tf: '4h', right: 1 }).text).toBe('bullish · confirmed 6 bars ago · confirm 1');
  });

  it('divergence rows: 30 bars is n/a · not enough history', () => {
    expect(evaluate('rsiDiv', at4h(BULL.slice(0, 30)), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
    expect(evaluate('stochDiv', at4h(BULL.slice(0, 30)), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
    expect(evaluate('stochDiv', checkData(), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it("defaultChecklist has the nine rows in the spec's order", () => {
    expect(defaultChecklist().map((r) => [r.id, r.defId, r.params.tf ?? null])).toEqual([
      ['default-0', 'volume', null],
      ['default-1', 'funding', null],
      ['default-2', 'priceOi', '4h'],
      ['default-3', 'trend', '4h'],
      ['default-4', 'trend', '1d'],
      ['default-5', 'rsiDiv', '4h'],
      ['default-6', 'rsiDiv', '1d'],
      ['default-7', 'stochDiv', '4h'],
      ['default-8', 'stochDiv', '1d'],
    ]);
  });
});

/** 1h values 1..100 in percent: p20 = 20.8, p80 = 80.2 by linear interpolation. */
const RANGE = Array.from({ length: 100 }, (_, i) => i + 1);
const positioning = (defId: string, now5m: number[], hourly: number[], params = {}, patch: Partial<CheckData> = {}) => {
  const kind = defId === 'topTraders' ? 'topTraders' : 'longShort';
  return evaluate(defId, checkData({ ratios: { [`${kind}:5m`]: ratioSeries(now5m, '5m'), [`${kind}:1h`]: ratioSeries(hourly, '1h') }, ...patch }), params);
};

describe.each([
  ['longShort', 'accounts'],
  ['topTraders', 'top traders'],
])('%s', (defId, who) => {
  it(`${defId}: at p80 exactly leans short, just below is neutral, at p20 exactly leans long`, () => {
    expect(positioning(defId, [80.2], RANGE)).toEqual({ lean: 'short', text: `80.2 % long · 7d p20 20.8 / p80 80.2 · ${who} crowded long` });
    expect(positioning(defId, [80.1], RANGE)).toEqual({ lean: 'neutral', text: '80.1 % long · 7d p20 20.8 / p80 80.2' });
    expect(positioning(defId, [20.8], RANGE)).toEqual({ lean: 'long', text: `20.8 % long · 7d p20 20.8 / p80 80.2 · ${who} crowded short` });
  });

  it(`${defId}: reads the newest 5m point`, () => {
    expect(positioning(defId, [10, 50], RANGE).lean).toBe('neutral');
    expect(positioning(defId, [50, 10], RANGE).lean).toBe('long');
  });

  it(`${defId}: a flat series is neutral`, () => {
    expect(positioning(defId, [60], new Array(100).fill(60)).lean).toBe('neutral');
  });

  it(`${defId}: the percentile inputs move the thresholds`, () => {
    expect(positioning(defId, [70], RANGE).lean).toBe('neutral');
    expect(positioning(defId, [70], RANGE, { highPct: 60 }).lean).toBe('short');
    expect(positioning(defId, [30], RANGE, { lowPct: 40 }).lean).toBe('long');
    expect(positioning(defId, [70], RANGE, { highPct: 60, lowPct: 40 }).text).toBe(`70.0 % long · 7d p40 40.6 / p60 60.4 · ${who} crowded long`);
  });

  it(`${defId}: days 1 reads only the last 24 hourly points`, () => {
    // 76 old points at 90, then 24 points 1..24: over one day p80 is 19.4.
    const hourly = [...new Array(76).fill(90), ...Array.from({ length: 24 }, (_, i) => i + 1)];
    expect(positioning(defId, [20], hourly, { days: 1 })).toMatchObject({ lean: 'short' });
    expect(positioning(defId, [20], hourly, { days: 1 }).text).toContain('1d p20 5.6 / p80 19.4');
    // Over 7 days the same value sits at the bottom of the range (p20 20.8).
    expect(positioning(defId, [20], hourly).lean).toBe('long');
  });

  it(`${defId}: a new listing has n/a with the reason`, () => {
    expect(positioning(defId, [50], RANGE.slice(0, 47))).toEqual({ lean: 'na', text: 'n/a · not enough history (47 h)' });
    expect(positioning(defId, [], RANGE)).toEqual({ lean: 'na', text: 'n/a · no data yet' });
    expect(positioning(defId, [], [])).toEqual({ lean: 'na', text: 'n/a · no data yet' });
    expect(evaluate(defId, checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it(`${defId}: shares the crowd vote and never says buy or sell`, () => {
    const def = getCheck(defId)!;
    expect(def.voteGroup?.(cleanParams(def, {}))).toBe('crowd');
    expect(def.role).toBe('direction');
    for (const v of [80.2, 50, 20.8]) expect(positioning(defId, [v], RANGE).text).not.toMatch(/buy|sell/i);
  });
});

/** Exposure points: long-side and short-side taker volume. */
const flows = (pairs: [number, number][]) => pairs.map(([long, short], i) => ({ t: i * 300_000, long, short }));
const exposure = (pairs: [number, number][], params = {}) => evaluate('exposure', checkData({ ratios: { 'exposure:5m': flows(pairs) } }), params);
const repeat = (count: number, pair: [number, number]): [number, number][] => Array.from({ length: count }, () => pair);

describe('exposure', () => {
  it('exposure: names the heavy side at 55 / 45 over the last hour', () => {
    expect(exposure(repeat(12, [55, 45]))).toEqual({ lean: 'neutral', text: '55.0 % long-side over 1h · long-side heavy' });
    expect(exposure(repeat(12, [45, 55]))).toEqual({ lean: 'neutral', text: '45.0 % long-side over 1h · short-side heavy' });
    expect(exposure(repeat(12, [50, 50]))).toEqual({ lean: 'neutral', text: '50.0 % long-side over 1h · balanced' });
  });

  it('exposure: sums only the newest points', () => {
    const pairs = [...repeat(20, [10, 90]), ...repeat(3, [60, 40])];
    expect(exposure(pairs, { points: 3 }).text).toBe('60.0 % long-side over 15 min · long-side heavy');
  });

  it('exposure: uses the points there are when fewer than asked', () => {
    expect(exposure([[30, 70], [30, 70]]).text).toBe('30.0 % long-side over 10 min · short-side heavy');
  });

  it('exposure: no volume and no data are n/a', () => {
    expect(exposure(repeat(12, [0, 0]))).toEqual({ lean: 'na', text: 'n/a · no volume' });
    expect(exposure([])).toEqual({ lean: 'na', text: 'n/a · no data yet' });
    expect(evaluate('exposure', checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it('exposure: is a condition and never says buy or sell', () => {
    expect(getCheck('exposure')!.role).toBe('condition');
    expect(getCheck('exposure')!.voteGroup).toBeUndefined();
    for (const p of [[55, 45], [45, 55], [50, 50]] as [number, number][]) expect(exposure(repeat(12, p)).text).not.toMatch(/buy|sell/i);
  });
});

const depthRow = (avgBidPct: number, bandPct = 1) => evaluate('depth', checkData({ depth: { t: 1, bidPct: 50, avgBidPct, bandPct } }));

describe('depth', () => {
  it('depth: names the heavy side at 60 / 40 of the 60 s average', () => {
    expect(depthRow(60)).toEqual({ lean: 'neutral', text: 'bids 60.0 % / asks 40.0 % within ±1 % · 60 s avg · bid-heavy' });
    expect(depthRow(59.9).text).toBe('bids 59.9 % / asks 40.1 % within ±1 % · 60 s avg · balanced');
    expect(depthRow(40).text).toBe('bids 40.0 % / asks 60.0 % within ±1 % · 60 s avg · ask-heavy');
  });

  it('depth: names the band actually covered', () => {
    expect(depthRow(50, 0.21).text).toBe('bids 50.0 % / asks 50.0 % within ±0.21 % · 60 s avg · balanced');
  });

  it('depth: n/a while there is no reading', () => {
    expect(evaluate('depth', checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it('depth: is a condition and never says buy or sell', () => {
    expect(getCheck('depth')!.role).toBe('condition');
    for (const v of [60, 50, 40]) expect(depthRow(v).text).not.toMatch(/buy|sell/i);
  });
});

describe('Milestone 3 rows in the registry', () => {
  it('finds the four new rows', () => {
    for (const id of ['longShort', 'topTraders', 'exposure', 'depth']) expect(getCheck(id)?.id).toBe(id);
  });
});
