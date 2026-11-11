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
