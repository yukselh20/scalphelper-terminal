import { describe, expect, it } from 'vitest';
import { OiHistory } from './oiHistory';

const MIN = 60_000;
const make = () => new OiHistory(15 * MIN, 60 * MIN);
const T = 1_794_440_000_000;

describe('OiHistory.changePct', () => {
  it('reports the change against the sample exactly one window ago', () => {
    const h = make();
    h.add('A', T - 15 * MIN, 100);
    h.add('A', T, 110);
    expect(h.changePct('A', T)).toBeCloseTo(10, 10);
  });

  it('is null until the history covers the window', () => {
    const h = make();
    h.add('A', T - 14 * MIN, 100);
    h.add('A', T, 110);
    expect(h.changePct('A', T)).toBeNull();
    expect(h.changePct('unknown', T)).toBeNull();
  });

  it('uses the newest sample at or before the cutoff, never one after it', () => {
    const h = make();
    h.add('A', T - 16 * MIN, 50);
    h.add('A', T - 15.5 * MIN, 80);
    h.add('A', T - 14.5 * MIN, 500);
    h.add('A', T, 100);
    expect(h.changePct('A', T)).toBeCloseTo(25, 10);
  });

  it('is null when the base value is zero', () => {
    const h = make();
    h.add('A', T - 15 * MIN, 0);
    h.add('A', T, 5);
    expect(h.changePct('A', T)).toBeNull();
  });

  it('is null when the only base sample is far older than the window', () => {
    const h = make();
    h.add('A', T - 40 * MIN, 100);
    h.add('A', T, 110);
    expect(h.changePct('A', T)).toBeNull();
  });

  it('is null when the latest sample is stale', () => {
    const h = make();
    h.add('A', T - 30 * MIN, 100);
    h.add('A', T - 15 * MIN, 110);
    expect(h.changePct('A', T)).toBeNull();
  });

  it('reports negative changes', () => {
    const h = make();
    h.add('A', T - 15 * MIN, 200);
    h.add('A', T, 150);
    expect(h.changePct('A', T)).toBeCloseTo(-25, 10);
  });
});

describe('OiHistory storage', () => {
  it('drops samples older than the retention', () => {
    const h = make();
    h.add('A', T - 61 * MIN, 1);
    h.add('A', T - 30 * MIN, 2);
    h.add('A', T, 3);
    expect(h.samples('A').map((s) => s.oi)).toEqual([2, 3]);
  });

  it('keeps samples sorted and replaces a duplicate timestamp', () => {
    const h = make();
    h.add('A', T, 3);
    h.add('A', T - 10 * MIN, 1);
    h.add('A', T - 5 * MIN, 2);
    h.add('A', T - 5 * MIN, 9);
    expect(h.samples('A')).toEqual([
      { t: T - 10 * MIN, oi: 1 },
      { t: T - 5 * MIN, oi: 9 },
      { t: T, oi: 3 },
    ]);
  });

  it('ignores non-finite values', () => {
    const h = make();
    h.add('A', T, Number.NaN);
    expect(h.samples('A')).toEqual([]);
  });

  it('says whether a symbol already covers the window', () => {
    const h = make();
    expect(h.coversWindow('A', T)).toBe(false);
    h.add('A', T - 15 * MIN, 1);
    expect(h.coversWindow('A', T)).toBe(true);
  });

  it('round-trips through JSON', () => {
    const h = make();
    h.add('A', T - 10 * MIN, 1);
    h.add('A', T, 2);
    const copy = make();
    copy.load(JSON.parse(JSON.stringify(h.dump())), T);
    expect(copy.samples('A')).toEqual(h.samples('A'));
  });

  it('discards expired or malformed data on load', () => {
    const h = make();
    h.add('A', T, 2);
    const old = make();
    old.load(h.dump(), T + 120 * MIN);
    expect(old.samples('A')).toEqual([]);
    expect(() => make().load({ A: 'garbage', B: [[1]], C: null } as any, T)).not.toThrow();
    expect(() => make().load('nope' as any, T)).not.toThrow();
  });
});

describe('OiHistory: any window and retention', () => {
  it('changePctOver: the change over 5 and 60 minutes', () => {
    const h = make();
    h.add('A', T - 60 * MIN, 50);
    h.add('A', T - 5 * MIN, 80);
    h.add('A', T, 100);
    expect(h.changePctOver('A', T, 5 * MIN)).toBeCloseTo(25, 10);
    expect(h.changePctOver('A', T, 60 * MIN)).toBeCloseTo(100, 10);
    // The 15-minute column is unchanged by it.
    expect(h.changePct('A', T)).toBeNull();
  });

  it('changePctOver: null when the history does not reach back, or the latest is stale', () => {
    const h = make();
    h.add('A', T - 30 * MIN, 50);
    h.add('A', T, 100);
    expect(h.changePctOver('A', T, 60 * MIN)).toBeNull();
    expect(h.changePctOver('A', T + 10 * MIN, 5 * MIN)).toBeNull();
    expect(h.changePctOver('nope', T, 5 * MIN)).toBeNull();
  });

  it('setRetention keeps older samples, never less than the constructor value', () => {
    const h = make();
    h.setRetention(75 * MIN);
    h.add('A', T - 70 * MIN, 50);
    h.add('A', T, 100);
    expect(h.samples('A')).toHaveLength(2);
    const short = make();
    short.setRetention(10 * MIN);
    short.add('A', T - 50 * MIN, 50);
    short.add('A', T, 100);
    expect(short.samples('A')).toHaveLength(2);
    // Kept for the constructor's 60 minutes, not 10: the sample at T is 11 minutes old and stays.
    short.add('A', T + 11 * MIN, 100);
    expect(short.samples('A').map((s) => s.t)).toEqual([T, T + 11 * MIN]);
  });
});
