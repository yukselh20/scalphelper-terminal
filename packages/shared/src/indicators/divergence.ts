import type { Candle } from '../types';

export interface DivergenceOpts {
  /** Bars before a pivot that must all be beyond it. */
  left: number;
  /** Closed bars after a pivot that confirm it. */
  right: number;
  minBars: number;
  maxBars: number;
  hidden: boolean;
  /** "Only from extreme zone": regular divergences count only when pivot `a` was beyond these. */
  zone?: { low: number; high: number };
}

export type DivergenceKind = 'bull' | 'bear' | 'hiddenBull' | 'hiddenBear';
export interface DivergencePivot {
  i: number;
  price: number;
  osc: number;
}
export interface Divergence {
  kind: DivergenceKind;
  /** The earlier pivot. */
  a: DivergencePivot;
  /** The later pivot. */
  b: DivergencePivot;
  /** Bar index at which `b` was confirmed: `b.i + right`. */
  confirmedAt: number;
}

export const DIVERGENCE_DEFAULTS: DivergenceOpts = { left: 5, right: 2, minBars: 5, maxBars: 60, hidden: false };

/**
 * Regular (and optionally hidden) divergences between price pivots and an oscillator, textbook
 * pivot comparison. Pivots are found on wicks; the last candle is treated as still forming and is
 * never used, so a result never changes once returned.
 */
export function findDivergences(candles: Candle[], osc: (number | null)[], opts: DivergenceOpts): Divergence[] {
  const { left, right, minBars, maxBars, hidden, zone } = opts;
  const lastClosed = candles.length - 2;
  const out: Divergence[] = [];
  let prevLow: DivergencePivot | null = null;
  let prevHigh: DivergencePivot | null = null;

  /** Lowest (or highest) non-null oscillator value within one bar of `i`. */
  const oscAt = (i: number, low: boolean): number | null => {
    let best: number | null = null;
    for (let j = i - 1; j <= i + 1; j++) {
      const v = osc[j];
      if (v == null) continue;
      if (best === null || (low ? v < best : v > best)) best = v;
    }
    return best;
  };

  const pair = (a: DivergencePivot | null, b: DivergencePivot, low: boolean) => {
    if (!a) return;
    const distance = b.i - a.i;
    if (distance < minBars || distance > maxBars) return;
    let kind: DivergenceKind | null = null;
    if (low) {
      if (b.price < a.price && b.osc > a.osc) kind = 'bull';
      else if (hidden && b.price > a.price && b.osc < a.osc) kind = 'hiddenBull';
    } else {
      if (b.price > a.price && b.osc < a.osc) kind = 'bear';
      else if (hidden && b.price < a.price && b.osc > a.osc) kind = 'hiddenBear';
    }
    if (!kind) return;
    if (zone && kind === 'bull' && !(a.osc < zone.low)) return;
    if (zone && kind === 'bear' && !(a.osc > zone.high)) return;
    out.push({ kind, a, b, confirmedAt: b.i + right });
  };

  for (let i = left; i + right <= lastClosed; i++) {
    const bar = candles[i]!;
    let isLow = true;
    let isHigh = true;
    for (let j = i - left; j < i; j++) {
      if (!(bar.l < candles[j]!.l)) isLow = false;
      if (!(bar.h > candles[j]!.h)) isHigh = false;
    }
    for (let j = i + 1; j <= i + right; j++) {
      if (bar.l > candles[j]!.l) isLow = false;
      if (bar.h < candles[j]!.h) isHigh = false;
    }
    if (isLow) {
      const v = oscAt(i, true);
      if (v !== null) {
        const b = { i, price: bar.l, osc: v };
        pair(prevLow, b, true);
        prevLow = b;
      }
    }
    if (isHigh) {
      const v = oscAt(i, false);
      if (v !== null) {
        const b = { i, price: bar.h, osc: v };
        pair(prevHigh, b, false);
        prevHigh = b;
      }
    }
  }
  // Pivots are visited in bar order and confirmedAt = b.i + right, so `out` is already ordered.
  return out;
}
