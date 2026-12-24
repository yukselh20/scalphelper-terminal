import { describe, expect, it } from 'vitest';
import { outcomes, type Outcome } from './outcomes';
import { cols } from './testKlines';

const MIN = 60_000;
const HOUR = 3_600_000;
const T = Date.UTC(2024, 2, 1, 12, 0);
const COSTS = { feePct: 0.05, slipPct: 0.02 };
const FAR = T + 30 * 24 * HOUR;

/** 1m bars from `start` for `n` minutes; `price(i)` gives the close, open = previous close. */
const minutes = (start: number, n: number, price: (i: number) => number, extra: Record<number, { h?: number; l?: number }> = {}) =>
  cols(Array.from({ length: n }, (_, i) => ({ t: start + i * MIN, o: i === 0 ? 100 : price(i - 1), c: price(i), ...extra[i] })));
const byId = (list: Outcome[] | null, id: string) => list!.find((o) => o.horizon === id)!;
const ends = { symbolLastMs: FAR, dataEndMs: FAR };

describe('outcomes', () => {
  // Entry 100, then 102 from minute 1 on.
  const flatUp = minutes(T, 26 * 60, (i) => (i === 0 ? 100 : 102));

  it('long: gross and net after fee and slippage on both sides', () => {
    const o = byId(outcomes('long', T, flatUp, [], COSTS, ends), '1h');
    expect(o.entry).toBe(100);
    expect(o.exit).toBe(102);
    expect(o.grossPct).toBeCloseTo(2, 10);
    expect(o.netPct).toBeCloseTo(1.86, 10);
    expect(o.delisted).toBe(false);
    expect(o.incomplete).toBe(false);
  });

  it('short: the same path loses', () => {
    const o = byId(outcomes('short', T, flatUp, [], COSTS, ends), '1h');
    expect(o.grossPct).toBeCloseTo(-2, 10);
    expect(o.netPct).toBeCloseTo(-2.14, 10);
  });

  it('funding settled inside the window: longs pay a positive rate, shorts receive it', () => {
    const funding = [{ tMs: T + 30 * MIN, rate: 0.0001 }];
    expect(byId(outcomes('long', T, flatUp, funding, COSTS, ends), '1h').netPct).toBeCloseTo(1.85, 10);
    expect(byId(outcomes('short', T, flatUp, funding, COSTS, ends), '1h').netPct).toBeCloseTo(-2.13, 10);
  });

  it('short: a falling path wins; the return is a share of the entry price', () => {
    const down = minutes(T, 26 * 60, (i) => (i === 0 ? 100 : 80));
    const o = byId(outcomes('short', T, down, [], COSTS, ends), '4h');
    expect(o.grossPct).toBeCloseTo(20, 10);
    expect(o.netPct).toBeCloseTo(19.86, 10);
    // Bars reach from 100 (entry) down to 80: all in favour, nothing against.
    expect(o.mfePct).toBeCloseTo(20, 10);
    expect(o.maePct).toBeCloseTo(0, 10);
  });

  it('negative funding: shorts pay, longs receive; every settlement in the window adds up', () => {
    const funding = [{ tMs: T + 8 * HOUR, rate: -0.002 }, { tMs: T + 16 * HOUR, rate: 0.0005 }, { tMs: T + 24 * HOUR, rate: -0.001 }];
    const short = byId(outcomes('short', T, flatUp, funding, COSTS, ends), '24h');
    expect(short.fundingPct).toBeCloseTo(0.25, 10);
    expect(short.netPct).toBeCloseTo(-2 - 0.14 - 0.25, 10);
    const long = byId(outcomes('long', T, flatUp, funding, COSTS, ends), '24h');
    expect(long.fundingPct).toBeCloseTo(-0.25, 10);
    expect(long.netPct).toBeCloseTo(2 - 0.14 + 0.25, 10);
  });

  it('a settlement at entry does not count; one at exit does', () => {
    const atEntry = byId(outcomes('long', T, flatUp, [{ tMs: T, rate: 0.001 }], COSTS, ends), '1h');
    expect(atEntry.fundingPct).toBe(0);
    const atExit = byId(outcomes('long', T, flatUp, [{ tMs: T + HOUR, rate: 0.001 }], COSTS, ends), '1h');
    expect(atExit.fundingPct).toBeCloseTo(0.1, 10);
  });

  it('settlement stamps a few ms past the minute (as in the real files) count as on the minute', () => {
    // BTCUSDT-fundingRate-2025-01 settles at 1735689600015: 00:00:00.015.
    const D = 1735689600000;
    expect(1735689600015 - D).toBe(15);
    const path = minutes(D, 26 * 60, (i) => (i === 0 ? 100 : 102));
    const atEntry = byId(outcomes('long', D, path, [{ tMs: 1735689600015, rate: 0.001 }], COSTS, ends), '1h');
    expect(atEntry.fundingPct).toBe(0);
    const at24h = byId(outcomes('long', D, path, [{ tMs: D + 24 * HOUR + 15, rate: 0.001 }], COSTS, ends), '24h');
    expect(at24h.fundingPct).toBeCloseTo(0.1, 10);
  });

  it('no bar at the check minute: entry is the first bar after it, and horizons count from there', () => {
    const late = minutes(T + 2 * MIN, 26 * 60, (i) => (i === 0 ? 100 : 102));
    const o = byId(outcomes('long', T, late, [], COSTS, ends), '1h');
    expect(o.entryMs).toBe(T + 2 * MIN);
    expect(o.exitMs).toBe(T + 2 * MIN + HOUR);
  });

  it('no bar within 15 minutes of the check: no entry', () => {
    expect(outcomes('long', T, minutes(T + 16 * MIN, 100, () => 100), [], COSTS, ends)).toBeNull();
  });

  it('delisted 2 hours after entry: 1h normal, 4h and 24h exit at the last price, flagged', () => {
    const short = minutes(T, 120, (i) => 100 + i / 100);
    const list = outcomes('long', T, short, [], COSTS, { symbolLastMs: T + 120 * MIN, dataEndMs: FAR })!;
    expect(byId(list, '1h').delisted).toBe(false);
    for (const id of ['4h', '24h']) {
      const o = byId(list, id);
      expect(o.delisted).toBe(true);
      expect(o.heldMin).toBe(120);
      expect(o.exit).toBeCloseTo(100 + 119 / 100, 10);
    }
  });

  it('data ending 6 hours after entry: 24h incomplete, 4h not, and not delisted', () => {
    const list = outcomes('long', T, minutes(T, 6 * 60, () => 100), [], COSTS, { symbolLastMs: T + 6 * HOUR, dataEndMs: T + 6 * HOUR })!;
    expect(byId(list, '4h').incomplete).toBe(false);
    expect(byId(list, '24h').incomplete).toBe(true);
    expect(byId(list, '24h').delisted).toBe(false);
  });

  it('the next 1m month missing from the bucket: windows past the loaded months are incomplete, not shorter', () => {
    // Entry 2 h before the month ends; the next month's file is absent, the coin trades on.
    const list = outcomes('long', T, minutes(T, 2 * 60, () => 100), [], COSTS, { symbolLastMs: FAR, dataEndMs: FAR, m1EndMs: T + 2 * HOUR })!;
    expect(byId(list, '1h').incomplete).toBe(false);
    for (const id of ['4h', '24h']) {
      expect(byId(list, id).incomplete).toBe(true);
      expect(byId(list, id).delisted).toBe(false);
    }
  });

  it('MFE and MAE on 100 → 105 → 97 → 102', () => {
    const path = minutes(T, 70, (i) => (i < 10 ? 100 : i < 20 ? 105 : i < 30 ? 97 : 102));
    const long = byId(outcomes('long', T, path, [], COSTS, { symbolLastMs: FAR, dataEndMs: FAR }), '1h');
    expect(long.mfePct).toBeCloseTo(5, 10);
    expect(long.maePct).toBeCloseTo(-3, 10);
    const short = byId(outcomes('short', T, path, [], COSTS, { symbolLastMs: FAR, dataEndMs: FAR }), '1h');
    expect(short.mfePct).toBeCloseTo(3, 10);
    expect(short.maePct).toBeCloseTo(-5, 10);
  });
});
