import { describe, expect, it } from 'vitest';
import { ALERT_DEFAULTS, type AlertCondition, type SetupParams } from './alerts';
import { crowdCondition, dailyCondition, divergenceCondition, gainCondition, setupStage1, volumeCondition, type Stage1Pick } from './alertSetup';
import { ratioSeries, symbolInfo, watchRow } from './checklist/testData';
import { bullishCloses, fromCloses, randomWalk } from './indicators/testSeries';

const LONG: SetupParams = { ...ALERT_DEFAULTS.setup };
const SHORT: SetupParams = { ...ALERT_DEFAULTS.setup, side: 'short' };
const texts: string[] = [];
const seen = <C extends AlertCondition>(c: C): C => {
  texts.push(c.label, c.text);
  return c;
};

describe('setupStage1', () => {
  const symbols = ['A', 'B', 'C', 'D', 'E'].map((s) => symbolInfo({ id: `${s}USDT_PERP` })).concat(symbolInfo({ id: 'XUSDT_PERP', kind: 'tradfi' }));
  const rows = [
    watchRow({ id: 'AUSDT_PERP', chgPct: 10, volUsd: 100e6 }),
    watchRow({ id: 'BUSDT_PERP', chgPct: 30, volUsd: 20e6 }),
    watchRow({ id: 'CUSDT_PERP', chgPct: 30, volUsd: 500e6 }),
    watchRow({ id: 'DUSDT_PERP', chgPct: -5, volUsd: 60e6 }),
    watchRow({ id: 'EUSDT_PERP', chgPct: null, volUsd: 1e9 }),
    watchRow({ id: 'XUSDT_PERP', chgPct: 50, volUsd: 1e9 }),
  ];
  const ids = (picks: Stage1Pick[]) => picks.map((p) => p.symbol);

  it('long: top N by 24h % with volume rank at most M, ties by symbol, ordered by gain rank', () => {
    const picks = setupStage1(rows, symbols, 'crypto', { ...LONG, topN: 3, maxRank: 2, minVolUsd: 0 });
    expect(ids(picks)).toEqual(['CUSDT_PERP', 'AUSDT_PERP']);
    expect(picks[0]).toEqual({ symbol: 'CUSDT_PERP', gainRank: 2, volRank: 1, of: 4, chgPct: 30, volUsd: 500e6 });
  });

  it('long: the volume floor lets a coin with a low volume rank in', () => {
    const picks = setupStage1(rows, symbols, 'crypto', { ...LONG, topN: 3, maxRank: 2, minVolUsd: 15e6 });
    expect(ids(picks)).toEqual(['BUSDT_PERP', 'CUSDT_PERP', 'AUSDT_PERP']);
    expect(ids(setupStage1(rows, symbols, 'crypto', { ...LONG, topN: 3, maxRank: 2, minVolUsd: 25e6 }))).toEqual(['CUSDT_PERP', 'AUSDT_PERP']);
  });

  it('short: ranked by the largest loss', () => {
    const picks = setupStage1(rows, symbols, 'crypto', { ...SHORT, topN: 2, maxRank: 3, minVolUsd: 0 });
    expect(ids(picks)).toEqual(['DUSDT_PERP', 'AUSDT_PERP']);
    expect(picks[0]!.gainRank).toBe(1);
  });

  it('the market decides which coins count; a coin without 24h % never counts', () => {
    const all = setupStage1(rows, symbols, 'all', { ...LONG, topN: 1, maxRank: 500, minVolUsd: 0 });
    expect(all).toEqual([{ symbol: 'XUSDT_PERP', gainRank: 1, volRank: 1, of: 5, chgPct: 50, volUsd: 1e9 }]);
    expect(ids(setupStage1(rows, symbols, 'tradfi', { ...LONG, topN: 10, maxRank: 500 }))).toEqual(['XUSDT_PERP']);
    expect(ids(setupStage1(rows, symbols, 'crypto', { ...LONG, topN: 50, maxRank: 500 }))).not.toContain('EUSDT_PERP');
  });
});

describe('free conditions', () => {
  const pick: Stage1Pick = { symbol: 'HUMAUSDT_PERP', gainRank: 3, volRank: 7, of: 412, chgPct: 38.2, volUsd: 412e6 };

  it('gain and volume', () => {
    expect(seen(gainCondition(pick, LONG, 'crypto'))).toEqual({ label: 'Top gainer', held: true, text: '#3 of 412 crypto · +38.2 %' });
    expect(seen(gainCondition({ ...pick, chgPct: -12.04 }, SHORT, 'tradfi'))).toEqual({ label: 'Top loser', held: true, text: '#3 of 412 TradFi · −12.0 %' });
    expect(gainCondition(pick, LONG, 'all').text).toBe('#3 of all 412 · +38.2 %');
    expect(seen(volumeCondition(pick, LONG, 'crypto'))).toEqual({ label: 'Volume', held: true, text: '#7 of 412 · $412M' });
  });

  it('daily: above the open for long, below for short, equal is neither', () => {
    expect(seen(dailyCondition(0.0102, 0.0081, 'long', 5))).toEqual({ label: 'Daily green', held: true, text: '0.01020 above open 0.00810 (+25.9 %)' });
    expect(seen(dailyCondition(0.0081, 0.0081, 'long', 5))).toEqual({ label: 'Daily green', held: false, text: '0.00810 at open 0.00810 (0.0 %)' });
    expect(seen(dailyCondition(0.008, 0.0081, 'short', 5))).toEqual({ label: 'Daily red', held: true, text: '0.00800 below open 0.00810 (−1.2 %)' });
    expect(dailyCondition(0.0081, 0.0081, 'short', 5).held).toBe(false);
    expect(dailyCondition(0.0102, 0.0081, 'short', 5).held).toBe(false);
  });

  it('daily: no open or no price is n/a', () => {
    expect(seen(dailyCondition(1, null, 'long', 2))).toEqual({ label: 'Daily green', held: null, text: 'n/a · waiting for the daily candle' });
    expect(dailyCondition(null, 1, 'long', 2).held).toBeNull();
  });
});

describe('crowdCondition', () => {
  const OFF = { ...LONG, confirmPercentile: false };
  /** A week of hourly points between 46 and 55 % long. */
  const week = ratioSeries(Array.from({ length: 168 }, (_, i) => 46 + (i % 10)), '1h');

  it('without confirmation: under 50 % long holds for long, 50.0 does not', () => {
    expect(seen(crowdCondition(ratioSeries([49.9], '5m'), null, OFF, null, null))).toEqual({ label: 'Shorts majority', held: true, text: '49.9 % long' });
    expect(crowdCondition(ratioSeries([50], '5m'), null, OFF, null, null).held).toBe(false);
  });

  it('without confirmation, short: over 50 % long holds', () => {
    const off = { ...SHORT, confirmPercentile: false };
    expect(seen(crowdCondition(ratioSeries([50.1], '5m'), null, off, null, null))).toEqual({ label: 'Longs majority', held: true, text: '50.1 % long' });
    expect(crowdCondition(ratioSeries([50], '5m'), null, off, null, null).held).toBe(false);
  });

  it('funding is supporting text, native rate first; it never decides', () => {
    const row = watchRow({ fundingRate: -0.104 });
    const c = seen(crowdCondition(ratioSeries([44.2], '5m'), null, OFF, row, 1));
    expect(c).toEqual({ label: 'Shorts majority', held: true, text: '44.2 % long · funding −0.104 % / 1h (−0.832 % / 8h), shorts pay' });
    expect(crowdCondition(ratioSeries([50.2], '5m'), null, OFF, row, 1).held).toBe(false);
    expect(crowdCondition(ratioSeries([44.2], '5m'), null, OFF, watchRow({ fundingRate: 0.06 }), 8).text).toBe('44.2 % long · funding 0.060 % / 8h, longs pay');
    expect(crowdCondition(ratioSeries([44.2], '5m'), null, OFF, watchRow({ fundingRate: 0.01 }), 8).text).toBe('44.2 % long · funding 0.010 % / 8h');
  });

  it('with confirmation: at or below its own p20 and under 50 % holds', () => {
    const c = seen(crowdCondition(ratioSeries([44.2], '5m'), week, LONG, null, null));
    expect(c.held).toBe(true);
    expect(c.text).toMatch(/^44\.2 % long · 7d p20 4\d\.\d$/);
  });

  it('with confirmation: under p20 but at or over 50 % does not hold', () => {
    const high = ratioSeries(Array.from({ length: 168 }, (_, i) => 60 + (i % 10)), '1h');
    expect(crowdCondition(ratioSeries([55], '5m'), high, LONG, null, null).held).toBe(false);
  });

  it('with confirmation, short: at or above p80 and over 50 %', () => {
    const c = seen(crowdCondition(ratioSeries([56], '5m'), week, SHORT, null, null));
    expect(c).toMatchObject({ label: 'Longs majority', held: true });
    expect(c.text).toMatch(/^56\.0 % long · 7d p80 5\d\.\d$/);
  });

  it('missing series are n/a with the reason', () => {
    expect(seen(crowdCondition(null, week, LONG, null, null))).toEqual({ label: 'Shorts majority', held: null, text: 'n/a · loading' });
    expect(crowdCondition(ratioSeries([44], '5m'), null, LONG, null, null)).toEqual({ label: 'Shorts majority', held: null, text: 'n/a · loading' });
    const short = ratioSeries(Array.from({ length: 31 }, () => 50), '1h');
    expect(crowdCondition(ratioSeries([44], '5m'), short, LONG, null, null).text).toBe('n/a · not enough history (31 h)');
    expect(crowdCondition([], null, OFF, null, null).held).toBeNull();
  });
});

describe('divergenceCondition', () => {
  // Ten flat bars, then the bullish series: RSI and %K pivots at 49 and 65, confirmed at 67; with
  // 72 candles the last closed bar is 70, so it was confirmed 3 bars ago.
  const BULL = [...new Array<number>(10).fill(bullishCloses()[0]!), ...bullishCloses()].slice(0, 72);
  const bull = fromCloses(BULL);
  const bear = fromCloses(BULL.map((c) => 200 - c));

  it('long: a bullish divergence holds; either takes RSI first on a tie', () => {
    const c = divergenceCondition(bull, LONG);
    seen(c);
    expect(c).toEqual({ label: 'Divergence 4h', held: true, text: 'RSI Bull, confirmed 3 bars ago', divKey: `bull:${bull[49]!.t}:${bull[65]!.t}` });
    expect(divergenceCondition(bull, { ...LONG, osc: 'stoch' }).text).toBe('Stoch RSI Bull, confirmed 3 bars ago');
    expect(divergenceCondition(bull, { ...LONG, divTf: '1h' }).label).toBe('Divergence 1h');
  });

  it('short: a bearish divergence holds; a bullish one does not count for short', () => {
    const c = seen(divergenceCondition(bear, SHORT));
    expect(c).toMatchObject({ held: true, text: 'RSI Bear, confirmed 3 bars ago' });
    // The bounce in the bullish series makes a lower high: a hidden bearish one, which counts for short.
    expect(divergenceCondition(bull, SHORT)).toMatchObject({ held: true, text: expect.stringContaining('H Bear') });
    expect(divergenceCondition(bull, { ...SHORT, hidden: false })).toMatchObject({ held: false, divKey: null });
    expect(divergenceCondition(bear, { ...LONG, hidden: false }).held).toBe(false);
  });

  it('older than fresh does not hold', () => {
    expect(seen(divergenceCondition(bull, { ...LONG, fresh: 3 }))).toEqual({ label: 'Divergence 4h', held: false, text: 'none in the last 3 bars', divKey: null });
  });

  it('a close below the second pivot cancels it', () => {
    const closes = [...BULL];
    closes[69] = 70;
    const c = seen(divergenceCondition(fromCloses(closes), LONG));
    expect(c).toMatchObject({ held: false, divKey: null });
    expect(c.text).toBe('RSI Bull cancelled · a close below its pivot');
  });

  it('hidden kinds count only when hidden is on', () => {
    // Seed 34: a hidden bullish RSI divergence confirmed 2 bars ago; the newest regular one is 65 bars old.
    const candles = randomWalk(120, 34);
    const on = seen(divergenceCondition(candles, { ...LONG, osc: 'rsi' }));
    expect(on).toMatchObject({ held: true, text: 'RSI H Bull, confirmed 2 bars ago' });
    expect(on.divKey).toMatch(/^hiddenBull:/);
    expect(divergenceCondition(candles, { ...LONG, osc: 'rsi', hidden: false })).toMatchObject({ held: false, text: 'none in the last 12 bars' });
  });

  it('missing or short history is n/a', () => {
    expect(seen(divergenceCondition(null, LONG))).toEqual({ label: 'Divergence 4h', held: null, text: 'n/a · loading', divKey: null });
    expect(divergenceCondition(bull.slice(0, 60), LONG)).toEqual({ label: 'Divergence 4h', held: null, text: 'n/a · not enough history', divKey: null });
  });
});

describe('wording', () => {
  it('no condition text says buy or sell', () => {
    expect(texts.length).toBeGreaterThan(20);
    for (const text of texts) expect(text).not.toMatch(/buy|sell/i);
  });
});
