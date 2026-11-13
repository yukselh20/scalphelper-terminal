import type { Candle } from '../types';

export const SOURCES = ['close', 'open', 'high', 'low', 'hl2', 'hlc3', 'ohlc4'] as const;
export type Source = (typeof SOURCES)[number];
export type Series = (number | null)[];

export function source(candles: Candle[], src: Source): number[] {
  switch (src) {
    case 'open':
      return candles.map((c) => c.o);
    case 'high':
      return candles.map((c) => c.h);
    case 'low':
      return candles.map((c) => c.l);
    case 'hl2':
      return candles.map((c) => (c.h + c.l) / 2);
    case 'hlc3':
      return candles.map((c) => (c.h + c.l + c.c) / 3);
    case 'ohlc4':
      return candles.map((c) => (c.o + c.h + c.l + c.c) / 4);
    default:
      return candles.map((c) => c.c);
  }
}

const nulls = (length: number): Series => new Array<number | null>(length).fill(null);

/** Calls `fn` with each full window of `n` values that has no missing value. */
function windows(values: Series, n: number, fn: (end: number) => number): Series {
  const out = nulls(values.length);
  if (n <= 0) return out;
  let missing = 0;
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null) missing++;
    if (i >= n && values[i - n] == null) missing--;
    if (i >= n - 1 && missing === 0) out[i] = fn(i);
  }
  return out;
}

/** Simple moving average; null until the window is full. */
export function sma(values: Series, n: number): Series {
  return windows(values, n, (end) => {
    let sum = 0;
    for (let i = end - n + 1; i <= end; i++) sum += values[i]!;
    return sum / n;
  });
}

/** Population standard deviation over a moving window. */
export function stdev(values: Series, n: number): Series {
  return windows(values, n, (end) => {
    let sum = 0;
    for (let i = end - n + 1; i <= end; i++) sum += values[i]!;
    const mean = sum / n;
    let squares = 0;
    for (let i = end - n + 1; i <= end; i++) squares += (values[i]! - mean) ** 2;
    return Math.sqrt(squares / n);
  });
}

/** A recursive average seeded with the simple average of the first `n` values present. */
function smoothed(values: Series, n: number, k: number): Series {
  const out = nulls(values.length);
  if (n <= 0) return out;
  let start = 0;
  while (start < values.length && values[start] == null) start++;
  if (values.length - start < n) return out;
  let sum = 0;
  for (let i = start; i < start + n; i++) {
    if (values[i] == null) return out;
    sum += values[i]!;
  }
  let prev = sum / n;
  out[start + n - 1] = prev;
  for (let i = start + n; i < values.length; i++) {
    const value = values[i];
    if (value == null) break; // a gap ends the series: nothing after it can be trusted
    prev = prev + (value - prev) * k;
    out[i] = prev;
  }
  return out;
}

/** Exponential moving average (weight 2 / (n + 1)). */
export function emaOf(values: Series, n: number): Series {
  return smoothed(values, n, 2 / (n + 1));
}

/** Wilder's moving average (weight 1 / n), as used by RSI. */
export function rma(values: Series, n: number): Series {
  return smoothed(values, n, 1 / n);
}
