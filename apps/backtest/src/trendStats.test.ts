import { describe, expect, it } from 'vitest';
import { compound, maxDrawdown, meanT, neweyWestAlpha, neweyWestLags, sharpe, verdict } from './trendStats';

describe('trend statistics', () => {
  it('compounds, and finds the deepest fall from a peak, the starting equity included', () => {
    expect(compound([0.1, -0.5, 0.2])).toBeCloseTo(1.1 * 0.5 * 1.2 - 1, 12);
    expect(maxDrawdown([0.1, -0.5, 0.2, -0.3])).toBeCloseTo(1 - 0.5 * 1.2 * 0.7, 12);
    expect(maxDrawdown([-0.2, 0.1])).toBeCloseTo(0.2, 12);
  });

  it('annualises Sharpe with √365 and the sample deviation', () => {
    expect(sharpe([0.01, 0.03])).toBeCloseTo((0.02 / Math.sqrt(0.0002)) * Math.sqrt(365), 10);
  });

  it('uses the registered lag rule', () => {
    expect(neweyWestLags(1765)).toBe(7);
  });

  it('mean t: hand-worked, no lag and one lag', () => {
    // mean 2, residuals -1 1 0: S0 = 2; lag 1 autocovariance = -1, Bartlett weight 1/2 → S = 2 - 1 = 1.
    expect(meanT([1, 3, 2], 0)).toBeCloseTo(2 / Math.sqrt(2 / 9), 12);
    expect(meanT([1, 3, 2], 1)).toBeCloseTo(2 / Math.sqrt(1 / 9), 12);
  });

  it('alpha: hand-worked regression, no lag and one lag', () => {
    // x = 0 1 2 3, y = 1 1 3 3: slope 0.8, intercept 0.8, residuals 0.2 -0.6 0.6 -0.2.
    // Influence of each row on the intercept h = 0.7 0.4 0.1 -0.2; g = h·e = 0.14 -0.24 0.06 0.04.
    const g = [0.14, -0.24, 0.06, 0.04];
    const v0 = g.reduce((s, v) => s + v * v, 0);
    const v1 = v0 + (g[0]! * g[1]! + g[1]! * g[2]! + g[2]! * g[3]!);
    const r = neweyWestAlpha([1, 1, 3, 3], [0, 1, 2, 3], 0);
    expect(r.beta).toBeCloseTo(0.8, 12);
    expect(r.alpha).toBeCloseTo(0.8, 12);
    expect(r.t).toBeCloseTo(0.8 / Math.sqrt(v0), 10);
    expect(neweyWestAlpha([1, 1, 3, 3], [0, 1, 2, 3], 1).t).toBeCloseTo(0.8 / Math.sqrt(v1), 10);
  });
});

describe('verdict', () => {
  const ok = { alphaT: 2, firstHalf: 0.01, secondHalf: 0.01, contributions: new Map([['A', 0.5], ['B', 0.5]]) };
  it('passes only when all three conditions hold, at the limits', () => {
    expect(verdict(ok).pass).toBe(true);
  });
  it.each([
    ['t below 2', { alphaT: 1.99 }],
    ['t not a number', { alphaT: NaN }],
    ['first half not positive', { firstHalf: 0 }],
    ['second half negative', { secondHalf: -0.01 }],
    ['one coin above half of the profit', { contributions: new Map([['A', 0.51], ['B', 0.49]]) }],
    ['no profit at all', { contributions: new Map([['A', -0.5], ['B', -0.5]]) }],
  ])('not proven: %s', (_name, change) => {
    expect(verdict({ ...ok, ...change }).pass).toBe(false);
  });
  it('names the largest coin share', () => {
    expect(verdict({ ...ok, contributions: new Map([['A', 0.9], ['B', 0.3], ['C', -0.2]]) }).top).toEqual({ coin: 'A', share: 0.9 });
  });
});
