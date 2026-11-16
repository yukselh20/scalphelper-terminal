// Hand-built series for indicator and checklist tests. Not exported from the package.
import type { Candle } from '../types';

export const HOUR = 3600;

/**
 * Candles one hour apart with the given lows (and highs; by default one above the low). Open and
 * close sit between them, so the wick extremes are exactly `lows` and `highs`.
 */
export function bars(lows: number[], highs?: number[]): Candle[] {
  return lows.map((l, i) => {
    const h = highs?.[i] ?? l + 1;
    const mid = (l + h) / 2;
    return { t: i * HOUR, o: mid, h, l, c: mid, v: 10 };
  });
}

/** `n` copies of `value`, with `at` overriding single indexes. */
export function flat(n: number, value: number, at: Record<number, number> = {}): number[] {
  return Array.from({ length: n }, (_, i) => at[i] ?? value);
}

/** Deterministic pseudo-random numbers in [0, 1) (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random walk of `n` hourly candles starting at 100. */
export function randomWalk(n: number, seed = 1): Candle[] {
  const rand = seeded(seed);
  const out: Candle[] = [];
  let prev = 100;
  for (let i = 0; i < n; i++) {
    const c = prev * (1 + (rand() - 0.5) * 0.04);
    const h = Math.max(prev, c) * (1 + rand() * 0.01);
    const l = Math.min(prev, c) * (1 - rand() * 0.01);
    out.push({ t: i * HOUR, o: prev, h, l, c, v: 10 + rand() * 10 });
    prev = c;
  }
  return out;
}

/**
 * Closes that give RSI 14 and Stoch RSI %K a bullish divergence: a long sell-off to a low (both
 * oscillators bottom out), a bounce, a second drop with a one-bar pause just before it makes a
 * slightly lower low (so both oscillators are higher there), and a recovery that confirms it.
 */
export function bullishCloses(): number[] {
  const out: number[] = [];
  let p = 100;
  for (let i = 0; i < 30; i++) out.push((p += Math.sin(i) * 0.5));
  for (let i = 0; i < 10; i++) out.push((p -= 2.5)); // hard drop
  for (let i = 0; i < 8; i++) out.push((p += 1.6)); // bounce
  for (let i = 0; i < 6; i++) out.push((p -= 2.4)); // second drop
  out.push((p += 0.6)); // pause
  out.push((p -= 0.7)); // the lower low
  for (let i = 0; i < 8; i++) out.push((p += 1.2)); // recovery confirms the pivot
  return out;
}

/** Candles from closes: open at the previous close, wicks 0.2 beyond the body. */
export function fromCloses(closes: number[]): Candle[] {
  return closes.map((c, i) => {
    const o = closes[i - 1] ?? c;
    return { t: i * HOUR, o, h: Math.max(o, c) + 0.2, l: Math.min(o, c) - 0.2, c, v: 10 };
  });
}
