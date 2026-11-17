import { describe, expect, it } from 'vitest';
import { CHECK_MS, MarketTimeline, type Snapshot } from './market';
import type { KlineCols } from './parse';
import { byMonth, series15m } from './testKlines';
import type { UniverseSymbol } from './universe';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const D0 = Date.UTC(2023, 4, 10);
const sym = (binance: string, kind: 'crypto' | 'tradfi' = 'crypto'): UniverseSymbol => ({ binance, id: `${binance}_PERP`, kind });

function timeline(data: Record<string, KlineCols>) {
  const loaders = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, byMonth(v)]));
  return new MarketTimeline(Object.keys(data).map((b) => sym(b)), (b, month) => loaders[b]?.(month) ?? null);
}
const at = (tl: MarketTimeline, t: number): Snapshot => {
  const snaps = [...tl.snapshots(t, t)];
  expect(snaps).toHaveLength(1);
  return snaps[0]!;
};
const row = (s: Snapshot, id: string) => s.rows.find((r) => r.id === id);

describe('MarketTimeline', () => {
  it('checks every 15 minutes', () => {
    const tl = timeline({ AUSDT: series15m(D0, 200, () => ({ o: 1, c: 1 })) });
    const times = [...tl.snapshots(D0 + DAY, D0 + DAY + HOUR)].map((s) => s.tMs);
    expect(times).toEqual([0, 1, 2, 3, 4].map((i) => D0 + DAY + i * CHECK_MS));
  });

  it('never uses the bar that opens at the check time', () => {
    const T = D0 + DAY + 12 * HOUR + 15 * MIN;
    const bars = series15m(D0, 200, (i) => (D0 + i * 900_000 === T ? { o: 999, c: 999 } : { o: 2, c: 2 }));
    const s = at(timeline({ AUSDT: bars }), T);
    expect(row(s, 'AUSDT_PERP')!.price).toBe(2);
  });

  it('24h % against the open 24h ago and volume over the last 96 bars', () => {
    // 200 bars rising by 1 each; qv 10 each.
    const bars = series15m(D0, 200, (i) => ({ o: 100 + i, c: 101 + i, qv: 10 }));
    const T = D0 + 150 * 900_000;
    const r = row(at(timeline({ AUSDT: bars }), T), 'AUSDT_PERP')!;
    // Last closed bar is #149 (close 250); the bar opened at T − 24h is #54 (open 154).
    expect(r.price).toBe(250);
    expect(r.chgPct).toBeCloseTo((250 / 154 - 1) * 100, 10);
    expect(r.volUsd).toBe(960);
  });

  it('a coin listed 3 hours ago uses its first open and its 12 bars', () => {
    const start = D0 + DAY;
    const bars = series15m(start, 12, () => ({ o: 10, c: 12, qv: 5 }));
    const r = row(at(timeline({ NEWUSDT: bars }), start + 3 * HOUR), 'NEWUSDT_PERP')!;
    expect(r.chgPct).toBeCloseTo(20, 10);
    expect(r.volUsd).toBe(60);
  });

  it('a coin without a bar for 80 minutes is out of the market', () => {
    const bars = series15m(D0, 100, () => ({ o: 1, c: 1 }));
    const lastOpen = D0 + 99 * 900_000;
    const tl = timeline({ AUSDT: bars });
    expect(row(at(tl, lastOpen + 15 * MIN + 60 * MIN), 'AUSDT_PERP')).toBeDefined();
    expect(row(at(timeline({ AUSDT: bars }), lastOpen + 15 * MIN + 75 * MIN), 'AUSDT_PERP')).toBeUndefined();
  });

  it('relisted after months: out during the gap, then measured from its first bar back', () => {
    const before = series15m(Date.UTC(2023, 1, 1), 96 * 28, () => ({ o: 5, c: 5 }));
    const back = Date.UTC(2023, 5, 1);
    const after = series15m(back, 96 * 2, () => ({ o: 1, c: 2 }));
    const all: KlineCols = Object.fromEntries(Object.keys(before).map((k) => [k, Float64Array.from([...before[k as keyof KlineCols], ...after[k as keyof KlineCols]])])) as unknown as KlineCols;
    expect(row(at(timeline({ AUSDT: all }), Date.UTC(2023, 3, 15)), 'AUSDT_PERP')).toBeUndefined();
    const r = row(at(timeline({ AUSDT: all }), back + 2 * HOUR), 'AUSDT_PERP')!;
    expect(r.chgPct).toBeCloseTo(100, 10);
  });

  it('the daily open is the 00:00 bar of the check day, all day long', () => {
    const bars = series15m(D0, 300, (i) => ({ o: 100 + i, c: 101 + i }));
    const tl = timeline({ AUSDT: bars });
    const snaps = [...tl.snapshots(D0 + DAY + 15 * MIN, D0 + 2 * DAY - 15 * MIN)];
    expect(snaps[0]!.dayOpen('AUSDT_PERP')).toBe(196);
    expect(snaps.at(-1)!.dayOpen('AUSDT_PERP')).toBe(196);
  });

  it('crosses a month boundary with the previous month still in the 24h window', () => {
    const start = Date.UTC(2023, 4, 31);
    const bars = series15m(start, 192, (i) => ({ o: 100 + i, c: 101 + i, qv: 1 }));
    const r = row(at(timeline({ AUSDT: bars }), Date.UTC(2023, 5, 1, 12)), 'AUSDT_PERP')!;
    expect(r.volUsd).toBe(96);
  });

  it('lists the symbols of its rows with their market', () => {
    const tl = new MarketTimeline([sym('AUSDT'), sym('XAUUSDT', 'tradfi')], (b, m) => byMonth(series15m(D0, 200, () => ({ o: 1, c: 1 })))(m));
    const s = at(tl, D0 + DAY);
    expect(s.symbols.map((x) => [x.id, x.kind])).toEqual([
      ['AUSDT_PERP', 'crypto'],
      ['XAUUSDT_PERP', 'tradfi'],
    ]);
  });
});
