import type { Candle } from '../types';
import type { InputSpec, Mark, Params } from './types';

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

const BULLISH = new Set<DivergenceKind>(['bull', 'hiddenBull']);

/**
 * The newest divergence of `kinds` (all when absent), judged at the last closed bar (the last
 * candle is forming): fresh when confirmed fewer than `fresh` bars ago and no later close went
 * beyond its second pivot (below it for the bullish kinds, above for the bearish), cancelled when
 * such a close happened, none when there is no divergence that young.
 */
export function divergenceState(
  candles: Candle[],
  osc: (number | null)[],
  opts: DivergenceOpts,
  fresh: number,
  kinds?: DivergenceKind[],
): { status: 'fresh' | 'cancelled' | 'none'; div?: Divergence; age?: number } {
  const newest = findDivergences(candles, osc, opts)
    .filter((d) => !kinds || kinds.includes(d.kind))
    .at(-1);
  if (!newest) return { status: 'none' };
  const lastClosed = candles.length - 2;
  const age = lastClosed - newest.confirmedAt;
  if (age >= fresh) return { status: 'none' };
  const bull = BULLISH.has(newest.kind);
  const broken = candles.slice(newest.b.i + 1, lastClosed + 1).some((c) => (bull ? c.c < newest.b.price : c.c > newest.b.price));
  return { status: broken ? 'cancelled' : 'fresh', div: newest, age };
}

/** A divergence's identity: its kind and the open times of its two price pivots. */
export function divKey(div: Divergence, candles: Candle[]): string {
  return `${div.kind}:${candles[div.a.i]!.t}:${candles[div.b.i]!.t}`;
}

/** The nine divergence inputs shared by RSI and Stoch RSI; `low` / `high` are the extreme-zone defaults. */
export function divergenceInputs(low: number, high: number): InputSpec[] {
  const common = { group: 'Divergence', inLabel: false } as const;
  return [
    { key: 'div', label: 'Mark divergences', type: 'bool', default: true, ...common },
    { key: 'divRight', label: 'Confirm after (bars)', type: 'int', default: 2, min: 1, max: 10, ...common },
    { key: 'divLeft', label: 'Bars before pivot', type: 'int', default: 5, min: 1, max: 50, ...common },
    { key: 'divMin', label: 'Min bars between pivots', type: 'int', default: 5, min: 1, max: 200, ...common },
    { key: 'divMax', label: 'Max bars between pivots', type: 'int', default: 60, min: 2, max: 500, ...common },
    { key: 'divHidden', label: 'Hidden divergences', type: 'bool', default: false, ...common },
    { key: 'divZone', label: 'Only from extreme zone', type: 'bool', default: false, ...common },
    { key: 'divLow', label: 'Oversold below', type: 'float', default: low, min: 0, max: 100, ...common },
    { key: 'divHigh', label: 'Overbought above', type: 'float', default: high, min: 0, max: 100, ...common },
  ];
}

/** Detection options from cleaned params; null when marking is off. */
export function divergenceOptsFrom(params: Params): DivergenceOpts | null {
  if (params.div === false) return null;
  return {
    left: params.divLeft as number,
    right: params.divRight as number,
    minBars: params.divMin as number,
    maxBars: params.divMax as number,
    hidden: params.divHidden === true,
    ...(params.divZone === true ? { zone: { low: params.divLow as number, high: params.divHigh as number } } : {}),
  };
}

const LABELS: Record<DivergenceKind, string> = { bull: 'Bull', bear: 'Bear', hiddenBull: 'H Bull', hiddenBear: 'H Bear' };

/**
 * Two marks per divergence: one between the price pivots (label prefixed with `short`) and one
 * between the oscillator values on `plotKey`. Labels sit at the confirmation bar. `tag` names the
 * indicator in a price label merged with another one on the same bar.
 */
export function divergenceMarks(candles: Candle[], osc: (number | null)[], plotKey: string, short: string, params: Params, tag = short): Mark[] {
  const opts = divergenceOptsFrom(params);
  if (!opts) return [];
  const marks: Mark[] = [];
  for (const d of findDivergences(candles, osc, opts)) {
    const text = LABELS[d.kind];
    const tone = d.kind === 'bull' || d.kind === 'hiddenBull' ? 'up' : 'down';
    const dashed = d.kind === 'hiddenBull' || d.kind === 'hiddenBear';
    const key = `${d.kind}:${candles[d.a.i]!.t}:${candles[d.b.i]!.t}`;
    marks.push({ id: `${key}:price`, on: 'price', from: { i: d.a.i, value: d.a.price }, to: { i: d.b.i, value: d.b.price }, tone, dashed, label: { i: d.confirmedAt, text: `${short} ${text}`, source: tag, kind: text } });
    marks.push({ id: `${key}:${plotKey}`, on: plotKey, from: { i: d.a.i, value: d.a.osc }, to: { i: d.b.i, value: d.b.osc }, tone, dashed, label: { i: d.confirmedAt, text, kind: text } });
  }
  return marks;
}
