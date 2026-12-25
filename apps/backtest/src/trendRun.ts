import type { Cache } from './cache';
import { DAY_MS, dayOf, fundingKey, klineKey, monthsBetween } from './keys';
import { parseFunding } from './parse';
import { concatCols, DataStore } from './store';
import type { Mode, SimResult } from './trend';
import { dailySeries, eligibleSegments, type ContractInfo, type DayAxis, type DaySegment } from './trendData';
import { compound, maxDrawdown, meanT, neweyWestAlpha, neweyWestLags, sharpe, verdict } from './trendStats';

// The one registered run (docs/trials.md, trial 2): its dates and costs, loading a coin, the report.

const FIRST_MONTH = '2021-09';
const LAST_MONTH = '2026-10';
const DATA_START = Date.UTC(2021, 8, 1);
const DATA_END = Date.UTC(2026, 10, 1);
const dayIndex = (ms: number) => (ms - DATA_START) / DAY_MS;

export const AXIS: DayAxis = { startMs: DATA_START, days: dayIndex(DATA_END) };
export const FROM_DAY = dayIndex(Date.UTC(2022, 0, 1));
/** Last day of the first half. */
export const HALF_DAY = dayIndex(Date.UTC(2024, 4, 31));
export const TO_DAY = dayIndex(Date.UTC(2026, 9, 31));
export const COST_RATE = 0.0007;
export const TOP_N = 30;

export interface Coin {
  binance: string;
  firstMonth: string;
  lastMonth: string;
}

/** A coin's eligible segments from the cache alone. A file never downloaded is an error; one the bucket lacks is not. */
export function loadCoin(cache: Cache, coin: Coin, info: ContractInfo | undefined): DaySegment[] {
  const store = new DataStore(cache, 1);
  const from = coin.firstMonth > FIRST_MONTH ? coin.firstMonth : FIRST_MONTH;
  const to = coin.lastMonth < LAST_MONTH ? coin.lastMonth : LAST_MONTH;
  const months = from <= to ? monthsBetween(from, to) : [];
  const missingFundingMonths = new Set<string>();
  const bars = [];
  const funding: ReturnType<typeof parseFunding> = [];
  for (const m of months) {
    for (const key of [klineKey(coin.binance, '15m', m), fundingKey(coin.binance, m)])
      if (cache.state(key) === undefined) throw new Error(`not in the cache: ${key}`);
    bars.push(store.m15(coin.binance, m));
    if (cache.state(fundingKey(coin.binance, m)) === 'missing') missingFundingMonths.add(m);
    else funding.push(...store.funding(coin.binance, m));
  }
  const segments = dailySeries(concatCols(bars), {
    binance: coin.binance,
    axis: AXIS,
    funding,
    missingFundingMonths,
    dataEndMs: DATA_END,
    ...(info?.onboardDate ? { onboardMs: info.onboardDate } : {}),
  });
  return eligibleSegments(coin.binance, info, segments);
}

/** Every reported number of one version, against the benchmark. */
export function summarise(r: SimResult, benchmark: SimResult) {
  const ret = r.days.map((d) => d.ret);
  const half = HALF_DAY - FROM_DAY + 1;
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  return {
    net: compound(ret),
    annual: (1 + compound(ret)) ** (365 / ret.length) - 1,
    sharpe: sharpe(ret),
    maxDrawdown: maxDrawdown(ret),
    meanT: meanT(ret),
    firstHalf: compound(ret.slice(0, half)),
    secondHalf: compound(ret.slice(half)),
    alpha: r === benchmark ? null : neweyWestAlpha(ret, benchmark.days.map((d) => d.ret)),
    gross: mean(r.days.map((d) => d.gross)),
    maxGross: Math.max(...r.days.map((d) => d.gross)),
    yearlyTurnover: mean(r.days.map((d) => d.turnover)) * 365,
  };
}

export function renderTrend(runs: Record<Mode, SimResult>, commit: string): string {
  const versions: [string, SimResult][] = [
    ['Strategy (long/flat)', runs.long],
    ['Benchmark (always long)', runs.always],
    ['Long/short, information only', runs.longShort],
  ];
  const pct = (v: number, digits = 2) => `${v >= 0 ? '+' : '−'}${Math.abs(v * 100).toFixed(digits)} %`;
  const num = (v: number) => `${v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
  const s = versions.map(([name, r]) => ({ name, r, ...summarise(r, runs.always) }));
  const main = s[0]!;
  const v = verdict({ alphaT: main.alpha!.t, firstHalf: main.firstHalf, secondHalf: main.secondHalf, contributions: runs.long.contributions });
  const mark = (ok: boolean) => (ok ? 'met' : 'NOT met');
  const lines = [
    '# Daily trend backtest (docs/trials.md, trial 2)',
    '',
    `Commit ${commit}. ${dayOf(AXIS.startMs + FROM_DAY * DAY_MS)} to ${dayOf(AXIS.startMs + TO_DAY * DAY_MS)}, ${main.r.days.length} days, net of costs and funding.`,
    '',
    `## Verdict: ${v.pass ? '**Passed**' : '**Not proven**'}`,
    '',
    `- Alpha t >= 2: ${num(main.alpha!.t)}, ${mark(v.alphaOk)}`,
    `- Net return positive in both halves: ${pct(main.firstHalf)} and ${pct(main.secondHalf)}, ${mark(v.halvesOk)}`,
    `- No coin above 50 % of the profit: largest ${v.top.coin} ${Number.isFinite(v.top.share) ? pct(v.top.share, 1) : 'n/a'}, ${mark(v.coinOk)}`,
    '',
    '## Results',
    '',
    `| Version | Net return | Per year | Sharpe | Max drawdown | Alpha per year | Alpha t (NW, ${neweyWestLags(main.r.days.length)} lags) | Beta | Mean return t |`,
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...s.map((x) => `| ${x.name} | ${pct(x.net)} | ${pct(x.annual)} | ${num(x.sharpe)} | ${pct(-x.maxDrawdown)} | ${x.alpha ? pct(x.alpha.alpha * 365) : '–'} | ${x.alpha ? num(x.alpha.t) : '–'} | ${x.alpha ? num(x.alpha.beta) : '1.00'} | ${num(x.meanT)} |`),
    '',
    '## Halves, exposure, costs',
    '',
    '| Version | To 2024-05-31 | From 2024-06-01 | Mean gross | Max gross | Turnover per year | Costs (sum) | Funding paid (sum) | Trades | Held coin-days | …without a funding file |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...s.map((x) => `| ${x.name} | ${pct(x.firstHalf)} | ${pct(x.secondHalf)} | ${x.gross.toFixed(3)} | ${x.maxGross.toFixed(3)} | ${x.yearlyTurnover.toFixed(2)} | ${pct(x.r.costs)} | ${pct(x.r.funding)} | ${x.r.trades} | ${x.r.coinDays} | ${x.r.fundingMissingDays} |`),
    '',
    '## Strategy: coins with the largest contributions',
    '',
    '| Coin | Contribution | Share of the profit |',
    '|---|---:|---:|',
  ];
  const sorted = [...runs.long.contributions].sort((a, b) => b[1] - a[1]);
  const total = sorted.reduce((a, [, c]) => a + c, 0);
  const shown = sorted.length > 10 ? [...sorted.slice(0, 5), ...sorted.slice(-5)] : sorted;
  for (const [coin, c] of shown) lines.push(`| ${coin} | ${pct(c)} | ${pct(c / total, 1)} |`);
  return `${lines.join('\n')}\n`;
}
