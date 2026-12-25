import { dayMeanCi, quantile } from '@scalphelper/shared';

export { quantile };

/** Rows with fewer signals are "too few to judge". */
export const MIN_SIGNALS = 30;
/** A grid variant needs this many distinct signal days to be chosen. */
export const MIN_DAYS = 15;

/** One signal's result at one horizon. `day` = the UTC date of its check. */
export interface Sample {
  netPct: number;
  mfePct: number;
  maePct: number;
  delisted: boolean;
  day: string;
}

export interface Stat {
  n: number;
  days: number;
  winRate: number;
  mean: number;
  median: number;
  /** Each day's signals averaged first, then the days averaged: one wild day can't carry a row. */
  dayMean: number;
  /** 95 % interval of `dayMean` from a day-block bootstrap. */
  ci95: [number, number];
  mfeMedian: number;
  maeMedian: number;
  delistedShare: number;
  tooFew: boolean;
}

const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
const median = (a: number[]) => quantile(a, 0.5);

export function stat(samples: Sample[], opts: { resamples?: number; seed?: number } = {}): Stat {
  const nets = samples.map((s) => s.netPct);
  const { days, dayMean, ci95 } = dayMeanCi(samples.map((s) => ({ value: s.netPct, day: s.day })), opts);
  return {
    n: samples.length,
    days,
    winRate: samples.length ? nets.filter((v) => v > 0).length / samples.length : NaN,
    mean: mean(nets),
    median: median(nets),
    dayMean,
    ci95,
    mfeMedian: median(samples.map((s) => s.mfePct)),
    maeMedian: median(samples.map((s) => s.maePct)),
    delistedShare: samples.length ? samples.filter((s) => s.delisted).length / samples.length : NaN,
    tooFew: samples.length < MIN_SIGNALS,
  };
}

/**
 * The grid variant to judge out-of-sample, chosen in-sample only: the highest 4h day mean among
 * variants with ≥ 30 signals and ≥ 15 days whose 1h day mean is not below the baseline's 1h day
 * mean. Ties: more signals, then the id. A baseline without in-sample 1h results is an error.
 */
export function chooseVariant(isRows: { variant: string; stat4h: Stat; stat1h: Stat }[], baseline1h: Stat): string | null {
  // In a sound run the baseline fires far more often than any grid variant: none means a broken run.
  if (baseline1h.n === 0) throw new Error('the baseline has no in-sample 1h results, so the grid choice cannot be guarded; the run is broken (check signals.jsonl for baseline rows)');
  const guard = (s: Stat) => s.dayMean >= baseline1h.dayMean;
  const eligible = isRows.filter((r) => r.stat4h.n >= MIN_SIGNALS && r.stat4h.days >= MIN_DAYS && Number.isFinite(r.stat4h.dayMean) && guard(r.stat1h));
  eligible.sort((a, b) => b.stat4h.dayMean - a.stat4h.dayMean || b.stat4h.n - a.stat4h.n || (a.variant < b.variant ? -1 : 1));
  return eligible[0]?.variant ?? null;
}

/** Filter buckets kept in-sample: ≥ 30 signals and a 4h day mean at least the variant's own; n/a never. */
export function keptBuckets(isByBucket: Map<string, Stat>, isAll: Stat): string[] {
  return [...isByBucket.entries()].filter(([name, s]) => name !== 'n/a' && s.n >= MIN_SIGNALS && s.dayMean >= isAll.dayMean).map(([name]) => name);
}

export const period = (checkMs: number, isEndMs: number): 'IS' | 'OOS' => (checkMs <= isEndMs ? 'IS' : 'OOS');

export function quarter(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}
