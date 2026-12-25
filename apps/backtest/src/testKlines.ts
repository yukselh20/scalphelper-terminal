import type { KlineCols } from './parse';

/** Test helper: bars from plain objects (qv defaults to 1, h/l to the max/min of o and c). */
export function cols(bars: { t: number; o: number; c: number; h?: number; l?: number; qv?: number }[]): KlineCols {
  const n = bars.length;
  const out: KlineCols = { openMs: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n), qv: new Float64Array(n) };
  bars.forEach((b, i) => {
    out.openMs[i] = b.t;
    out.o[i] = b.o;
    out.c[i] = b.c;
    out.h[i] = b.h ?? Math.max(b.o, b.c);
    out.l[i] = b.l ?? Math.min(b.o, b.c);
    out.v[i] = 1;
    out.qv[i] = b.qv ?? 1;
  });
  return out;
}

/** `n` 15m bars from `startMs`, each from `f(i)`. */
export function series15m(startMs: number, n: number, f: (i: number) => { o: number; c: number; h?: number; l?: number; qv?: number }): KlineCols {
  return cols(Array.from({ length: n }, (_, i) => ({ t: startMs + i * 900_000, ...f(i) })));
}

export const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);

/** Splits one series by UTC month, as `load15m(binance, month)` serves files. */
export function byMonth(all: KlineCols): (month: string) => KlineCols | null {
  return (month) => {
    const idx: number[] = [];
    all.openMs.forEach((t, i) => {
      if (monthOf(t) === month) idx.push(i);
    });
    if (idx.length === 0) return null;
    const pick = (a: Float64Array) => Float64Array.from(idx.map((i) => a[i]!));
    return { openMs: pick(all.openMs), o: pick(all.o), h: pick(all.h), l: pick(all.l), c: pick(all.c), v: pick(all.v), qv: pick(all.qv) };
  };
}
