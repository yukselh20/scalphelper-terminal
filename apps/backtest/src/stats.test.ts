import { describe, expect, it } from 'vitest';
import { chooseVariant, keptBuckets, period, quarter, stat, type Sample, type Stat } from './stats';

const IS_END = Date.UTC(2025, 6, 1) - 1;
const sample = (netPct: number, day: string, patch: Partial<Sample> = {}): Sample => ({ netPct, mfePct: 1, maePct: -1, delisted: false, day, ...patch });
/** `n` samples over `days` days, each net `net`. */
const many = (n: number, net: number, days = n): Sample[] => Array.from({ length: n }, (_, i) => sample(net, `d${i % days}`));
const fake = (n: number, dayMean: number, days = 20): Stat => ({ ...stat(many(n, dayMean, days)), dayMean });

describe('stat', () => {
  it('fewer than 30 signals is too few to judge; 30 is enough', () => {
    expect(stat(many(29, 1)).tooFew).toBe(true);
    expect(stat(many(30, 1)).tooFew).toBe(false);
  });

  it('the day-weighted mean averages each day first', () => {
    const s = stat([sample(1, 'A'), sample(1, 'A'), sample(1, 'A'), sample(-1, 'B')]);
    expect(s.mean).toBeCloseTo(0.5, 10);
    expect(s.dayMean).toBeCloseTo(0, 10);
    expect(s.days).toBe(2);
    expect(s.winRate).toBeCloseTo(0.75, 10);
    expect(s.median).toBe(1);
  });

  it('the bootstrap interval is reproducible with the same seed and brackets the day mean', () => {
    const samples = Array.from({ length: 60 }, (_, i) => sample((i % 7) - 3, `d${i % 20}`));
    const a = stat(samples, { seed: 7 });
    const b = stat(samples, { seed: 7 });
    expect(a.ci95).toEqual(b.ci95);
    expect(a.ci95[0]).toBeLessThanOrEqual(a.dayMean);
    expect(a.ci95[1]).toBeGreaterThanOrEqual(a.dayMean);
  });

  it('MFE/MAE medians and the delisted share', () => {
    const s = stat([sample(1, 'A', { mfePct: 2, maePct: -3, delisted: true }), sample(1, 'A', { mfePct: 4, maePct: -1 })]);
    expect(s.mfeMedian).toBe(3);
    expect(s.maeMedian).toBe(-2);
    expect(s.delistedShare).toBe(0.5);
  });

  it('no samples: n 0 and too few', () => {
    const s = stat([]);
    expect(s.n).toBe(0);
    expect(s.tooFew).toBe(true);
  });
});

describe('chooseVariant', () => {
  const base1h = fake(100, 0);
  it('the best in-sample 4h day mean among variants with enough signals and days', () => {
    const rows = [
      { variant: 'a', stat4h: fake(29, 9), stat1h: fake(29, 1) },
      { variant: 'b', stat4h: fake(40, 2), stat1h: fake(40, 1) },
      { variant: 'c', stat4h: fake(40, 3, 10), stat1h: fake(40, 1, 10) },
    ];
    expect(chooseVariant(rows, base1h)).toBe('b');
  });

  it('skips the best 4h variant when its 1h result is below the baseline 1h', () => {
    const rows = [
      { variant: 'a', stat4h: fake(40, 5), stat1h: fake(40, -1) },
      { variant: 'b', stat4h: fake(40, 2), stat1h: fake(40, 0) },
    ];
    expect(chooseVariant(rows, base1h)).toBe('b');
  });

  it('ties go to more signals, then the id', () => {
    const rows = [
      { variant: 'b', stat4h: fake(40, 2), stat1h: fake(40, 1) },
      { variant: 'a', stat4h: fake(50, 2), stat1h: fake(50, 1) },
      { variant: 'c', stat4h: fake(50, 2), stat1h: fake(50, 1) },
    ];
    expect(chooseVariant(rows, base1h)).toBe('a');
  });

  it('a baseline with no in-sample 1h results stops with an error', () => {
    const rows = [{ variant: 'a', stat4h: fake(40, 2), stat1h: fake(40, 1) }];
    expect(() => chooseVariant(rows, fake(0, 0))).toThrow(/baseline has no in-sample/);
  });

  it('none eligible: null', () => {
    expect(chooseVariant([{ variant: 'a', stat4h: fake(10, 1), stat1h: fake(10, 1) }], base1h)).toBeNull();
  });
});

describe('keptBuckets', () => {
  it('keeps buckets at or above the variant mean with enough signals; never n/a', () => {
    const all = fake(200, 1);
    const by = new Map([
      ['< 5', fake(40, 1)],
      ['5 … 15', fake(40, 0.5)],
      ['≥ 30', fake(20, 4)],
      ['n/a', fake(60, 5)],
    ]);
    expect(keptBuckets(by, all)).toEqual(['< 5']);
  });
});

describe('period and quarter', () => {
  it('splits at the end of June 2025', () => {
    expect(period(Date.UTC(2025, 5, 30, 23, 45), IS_END)).toBe('IS');
    expect(period(Date.UTC(2025, 6, 1), IS_END)).toBe('OOS');
  });

  it('names calendar quarters', () => {
    expect(quarter(Date.UTC(2025, 6, 1))).toBe('2025Q3');
    expect(quarter(Date.UTC(2025, 11, 31))).toBe('2025Q4');
  });
});
