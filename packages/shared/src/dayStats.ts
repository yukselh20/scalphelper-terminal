// Statistics of trades and signals by day, shared by the backtest and the journal.

const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);

/** Quantile `q` (0-1) by linear interpolation; NaN for none. */
export function quantile(a: number[], q: number): number {
  if (a.length === 0) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** mulberry32: a small seeded generator, so a report is the same on every run. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DayMean {
  days: number;
  /** Each day's values averaged first, then the days averaged: one wild day can't carry a row. */
  dayMean: number;
  /** 95 % interval of `dayMean` from a day-block bootstrap. */
  ci95: [number, number];
}

export function dayMeanCi(samples: { value: number; day: string }[], opts: { resamples?: number; seed?: number } = {}): DayMean {
  const byDay = new Map<string, number[]>();
  for (const { value, day } of samples) {
    const list = byDay.get(day);
    if (list) list.push(value);
    else byDay.set(day, [value]);
  }
  const dayMeans = [...byDay.values()].map(mean);
  let ci95: [number, number] = [NaN, NaN];
  if (dayMeans.length > 0) {
    const rand = prng(opts.seed ?? 1);
    const resamples = opts.resamples ?? 2000;
    const draws: number[] = [];
    for (let r = 0; r < resamples; r++) {
      let sum = 0;
      for (let k = 0; k < dayMeans.length; k++) sum += dayMeans[Math.floor(rand() * dayMeans.length)]!;
      draws.push(sum / dayMeans.length);
    }
    ci95 = [quantile(draws, 0.025), quantile(draws, 0.975)];
  }
  return { days: byDay.size, dayMean: mean(dayMeans), ci95 };
}
