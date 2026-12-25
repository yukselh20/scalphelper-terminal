import { describe, expect, it } from 'vitest';
import { dayMeanCi } from './dayStats';
import { journalStats, stageOf } from './journalStats';
import { doneTrade } from './testTrades';

const many = (n: number, net: (i: number) => number, days: number) => Array.from({ length: n }, (_, i) => doneTrade(i, net(i), i % days));

describe('dayMeanCi', () => {
  it('gives the numbers the backtest gave before the move', () => {
    const samples = Array.from({ length: 60 }, (_, i) => ({ value: ((i * 37) % 11) - 4.5, day: `d${i % 23}` }));
    expect(dayMeanCi(samples)).toEqual({ days: 23, dayMean: 0.391304347826087, ci95: [-0.15960144927536235, 1.007246376811594] });
  });
});

describe('stages', () => {
  it.each([
    [29, 29, 'tooFew'],
    [30, 14, 'tooFew'],
    [100, 14, 'tooFew'],
    [30, 15, 'early'],
    [99, 40, 'early'],
    [100, 15, 'judged'],
  ])('%i trades on %i days: %s', (n, days, stage) => expect(stageOf(n, days)).toBe(stage));
});

describe('journalStats', () => {
  it('a verdict only from 100 trades, by the interval', () => {
    expect(journalStats(many(99, () => 1, 20), 'paper').verdict).toBeNull();
    expect(journalStats(many(100, (i) => 1 + (i % 3) / 10, 20), 'paper').verdict).toBe('winning');
    expect(journalStats(many(100, (i) => -1 - (i % 3) / 10, 20), 'paper').verdict).toBe('losing');
    expect(journalStats(many(100, (i) => (i % 20 < 10 ? 1 : -1), 20), 'paper').verdict).toBe('notProven');
  });
  it('the verdict is by the interval over days, not by the mean', () => {
    for (const sign of [1, -1]) {
      const s = journalStats(many(100, (i) => sign * (i % 20 < 10 ? 1.2 : -1), 20), 'paper');
      expect(Math.sign(s.all.meanNet!)).toBe(sign);
      expect(s.all.ci95![0]).toBeLessThan(0);
      expect(s.all.ci95![1]).toBeGreaterThan(0);
      expect(s.verdict).toBe('notProven');
    }
  });
  it('a trade belongs to the day it was entered', () => {
    const trades = many(30, () => 1, 14).map((t, i) => ({ ...t, exit: { ...t.exit!, t: t.exit!.t + (i % 2) * 86_400_000 } }));
    expect(journalStats(trades, 'paper').all).toMatchObject({ days: 14, stage: 'tooFew' });
  });
  it('net and net minus BTC, win rate, R and the horizons that are in', () => {
    const s = journalStats([doneTrade(0, 1, 0, { horizons: { '1h': { price: 1, fundingPct: 0, netPct: 3 } } }), doneTrade(1, -2, 0)], 'paper').all;
    expect(s.meanNet).toBeCloseTo(-0.5);
    expect(s.meanNetMinusBtc).toBeCloseTo(-0.75);
    expect(s.meanR).toBeCloseTo(-0.25);
    expect(s.winRate).toBe(0.5);
    expect(s.horizons).toEqual({ '1h': 3, '4h': null, '24h': null });
  });
  it('real and paper never mix; void, open and pending trades are only counted', () => {
    const trades = [
      doneTrade(0, 1, 0),
      doneTrade(1, 9, 0, { mode: 'real' }),
      doneTrade(2, -4, 0, { void: { t: 1, reason: 'wrong coin' } }),
      doneTrade(3, 0, 0, { exit: null, result: null }),
      doneTrade(4, 0, 0, { result: null }),
      doneTrade(5, 0, 0, { exit: null, result: null, void: { t: 1, reason: 'x' } }),
    ];
    const paper = journalStats(trades, 'paper');
    expect(paper.all).toMatchObject({ n: 1, meanNet: 1 });
    expect(paper).toMatchObject({ open: 1, pending: 1, void: { n: 2, measured: 1, meanR: -2 } });
    expect(journalStats(trades, 'real').all).toMatchObject({ n: 1, meanNet: 9 });
  });
  it('a trade waiting for data is pending: in no number, not among the open ones, and counted', () => {
    const open = { exit: null, result: null };
    const trades = [
      doneTrade(0, 1, 0),
      doneTrade(1, 0, 0, open),
      doneTrade(2, 0, 0, { ...open, waiting: 'waiting for 1m candles' }),
      doneTrade(3, 0, 0, { ...open, closeAskedAt: 5 }),
      doneTrade(4, 0, 0, { result: null }),
      doneTrade(5, 0, 0, { ...open, voidAskedAt: 5 }),
    ];
    expect(journalStats(trades, 'paper')).toMatchObject({ all: { n: 1 }, open: 1, pending: 4 });
  });
  it('trades with a minute that could not be checked are counted', () => {
    const exit = { ...doneTrade(1, 1, 0).exit!, partial: true };
    expect(journalStats([doneTrade(0, 1, 0), doneTrade(1, 1, 0, { exit })], 'paper')).toMatchObject({ all: { n: 2 }, flagged: 1 });
  });
  it('splits: a trade counts in each tag, whatever its case, and groups have a stage of their own', () => {
    const s = journalStats([...many(30, () => 1, 15), doneTrade(90, 1, 0, { tags: ['oi', 'level'], side: 'short', confidence: 3 })], 'paper');
    expect(s.byTag.map((g) => [g.key, g.stats.n, g.stats.stage])).toEqual([['OI', 31, 'early'], ['level', 1, 'tooFew']]);
    expect(s.bySide.map((g) => g.stats.n)).toEqual([30, 1]);
    expect(s.byConfidence.map((g) => g.stats.n)).toEqual([0, 30, 1]);
  });
  it('no trades: nothing breaks', () => {
    expect(journalStats([], 'real')).toMatchObject({ all: { n: 0, stage: 'tooFew' }, verdict: null, byTag: [] });
  });
});
