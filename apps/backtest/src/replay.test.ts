import { describe, expect, it } from 'vitest';
import { replay, type SignalRow } from './replay';
import { NO_DIV, shiftedBull, syntheticMarket, type CoinAt } from './testMarket';
import { DEFAULT_GRID, variantsFor, type Variant } from './variants';

const MIN = 60_000;
const HOUR = 3_600_000;
const D = Date.UTC(2023, 4, 10);
const at = (h: number, m = 0) => D + h * HOUR + m * MIN;

const only = (ids: string[]) => variantsFor('long', DEFAULT_GRID).filter((v) => ids.includes(v.id));
function run(coins: (t: number) => Record<string, CoinAt>, variants: Variant[], range: { startMs: number; signalsFromMs: number; toMs: number }) {
  const m = syntheticMarket(coins);
  const signals: SignalRow[] = [];
  const stats = replay(m.timeline, m.history, variants, range, (s) => signals.push(s));
  return { signals, stats, calls: m.calls };
}
const times = (signals: SignalRow[], variant: string) => signals.filter((s) => s.variant === variant).map((s) => s.checkMs);

describe('variantsFor', () => {
  it('full, baseline, five ablations and 72 grid variants, unique ids', () => {
    const v = variantsFor('long', DEFAULT_GRID);
    expect(v).toHaveLength(79);
    expect(new Set(v.map((x) => x.id)).size).toBe(79);
    expect(v.find((x) => x.id === 'baseline')!.assume).toEqual([3, 4, 5]);
    expect(v.find((x) => x.id === 'drop1')!.cap).toBe(Infinity);
    expect(v.find((x) => x.id === 'drop2')!.cap).toBe(15);
    expect(v.find((x) => x.id === 'full')!.params).toMatchObject({ side: 'long', topN: 10, maxRank: 30, minVolUsd: 50e6, hidden: true, divTf: '4h' });
    expect(v.find((x) => x.id === 'grid:n5-vstrict-p0-1h-h0')!.params).toMatchObject({ topN: 5, maxRank: 15, minVolUsd: 100e6, confirmPercentile: false, divTf: '1h', hidden: false });
  });
});

describe('replay', () => {
  const range = { startMs: at(8), signalsFromMs: at(8), toMs: at(20) };

  it('the full setup fires when its last condition turns true; the baseline when the coin enters the set', () => {
    // A is the top gainer from 09:00; its day turns green at 10:15.
    const coins = (t: number) => ({ AUSDT_PERP: { chgPct: t >= at(9) ? 40 : 0, dayOpen: t >= at(10, 15) ? 1 : 3 } });
    const { signals } = run(coins, only(['full', 'baseline']), range);
    expect(times(signals, 'full')).toEqual([at(10, 15)]);
    expect(times(signals, 'baseline')).toEqual([at(8)]);
    expect(signals.find((s) => s.variant === 'full')!.conditions.map((c) => c.held)).toEqual([true, true, true, true, true]);
  });

  it('staying true for 10 hours fires once', () => {
    const { signals } = run(() => ({ AUSDT_PERP: { chgPct: 40 } }), only(['full']), range);
    expect(times(signals, 'full')).toEqual([at(8)]);
  });

  it('a new divergence at the next 4h close after the cooldown fires again', () => {
    const coins = (t: number) => ({ AUSDT_PERP: { chgPct: 40, candles: t >= at(12) ? shiftedBull(4) : shiftedBull(0) } });
    const { signals } = run(coins, only(['full', 'drop5']), range);
    expect(times(signals, 'full')).toEqual([at(8), at(12)]);
    expect(times(signals, 'drop5')).toEqual([at(8)]);
  });

  it('a signal before signalsFromMs is not emitted, but its cooldown still holds', () => {
    // True at 08:00, red day at 09:30, true again at 10:00 (inside 4h of 08:00).
    const coins = (t: number) => ({ AUSDT_PERP: { chgPct: 40, dayOpen: t >= at(9, 30) && t < at(10) ? 3 : 1 } });
    const { signals } = run(coins, only(['full']), { startMs: at(8), signalsFromMs: at(9), toMs: at(11) });
    expect(signals).toEqual([]);
  });

  it('drop1 lifts the short-list cap: 20 coins passing volume all fire', () => {
    const coins = () => Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`C${i}USDT_PERP`, { chgPct: -i }]));
    const { signals } = run(coins, only(['drop1']), { startMs: at(8), signalsFromMs: at(8), toMs: at(8) });
    expect(signals).toHaveLength(20);
    expect(signals[0]!.conditions[0]).toMatchObject({ held: true, text: 'assumed' });
  });

  it('no divergence: the full setup does not fire, drop5 does', () => {
    const { signals } = run(() => ({ AUSDT_PERP: { chgPct: 40, candles: NO_DIV } }), only(['full', 'drop5']), { startMs: at(8), signalsFromMs: at(8), toMs: at(9) });
    expect(times(signals, 'full')).toEqual([]);
    expect(times(signals, 'drop5')).toEqual([at(8)]);
  });

  it('candles are read once per closed 4h bar per coin, shared by variants', () => {
    const { calls } = run(() => ({ AUSDT_PERP: { chgPct: 40 } }), only(['full', 'drop3']), { startMs: at(8), signalsFromMs: at(8), toMs: at(11, 45) });
    expect(calls.candles).toBe(1);
  });

  it('counts n/a crowd readings of the first variant', () => {
    const { stats } = run(() => ({ AUSDT_PERP: { chgPct: 40 } }), only(['full']), { startMs: at(8), signalsFromMs: at(8), toMs: at(9) });
    expect(stats.checks).toBe(5);
    expect(stats.naCrowd).toBe(0);
  });
});
