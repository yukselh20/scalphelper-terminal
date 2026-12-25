import { bucket, DEFAULT_BUCKETS, type BucketSpec, type Readings } from './filters';
import type { Costs, HorizonId, Outcome } from './outcomes';
import type { SignalRow } from './replay';
import { chooseVariant, keptBuckets, MIN_SIGNALS, period, quantile, quarter, stat, type Sample, type Stat } from './stats';

export interface Coverage {
  symbols: number;
  delisted: number;
  fromMs: number;
  toMs: number;
  /** Files absent from the bucket, by data type. */
  missing: Record<string, number>;
  checks: number;
  naCrowd: number;
  naDiv: number;
  noEntry: number;
  /** Signals whose horizon ran past the data end, by horizon. */
  incomplete: Record<string, number>;
}

export interface ReportInput {
  side: 'long' | 'short';
  signals: { row: SignalRow; outcomes: Outcome[] | null; readings: Readings }[];
  coverage: Coverage;
  costs: Costs;
  isEndMs: number;
  commit: string;
  buckets?: BucketSpec;
}

type Sig = ReportInput['signals'][number];
const HORIZONS: HorizonId[] = ['1h', '4h', '24h'];
const PERIODS = ['IS', 'OOS'] as const;
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const time = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
const pct = (v: number) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)} %` : '–');
const share = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(0)} %` : '–');

/** Samples at one horizon; incomplete windows and signals without an entry are left out. */
function samples(sigs: Sig[], h: HorizonId): Sample[] {
  const out: Sample[] = [];
  for (const s of sigs) {
    const o = s.outcomes?.find((x) => x.horizon === h);
    if (!o || o.incomplete) continue;
    out.push({ netPct: o.netPct, mfePct: o.mfePct, maePct: o.maePct, delisted: o.delisted, day: date(s.row.checkMs) });
  }
  return out;
}

const STAT_HEAD = '| Variant | Period | Horizon | Signals | Days | Win | Mean | Median | Day mean | 95 % CI (day mean) | MFE med | MAE med | Delisted |\n|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|';
function statRow(label: string, per: string, h: string, s: Stat): string {
  // Too few: no verdict columns and no percentiles (the MFE and MAE medians are left out too).
  if (s.tooFew) return `| ${label} | ${per} | ${h} | ${s.n} | ${s.days} | too few to judge | | | | | | | ${share(s.delistedShare)} |`;
  const judged = `${share(s.winRate)} | ${pct(s.mean)} | ${pct(s.median)} | ${pct(s.dayMean)} | ${pct(s.ci95[0])} … ${pct(s.ci95[1])}`;
  return `| ${label} | ${per} | ${h} | ${s.n} | ${s.days} | ${judged} | ${pct(s.mfeMedian)} | ${pct(s.maeMedian)} | ${share(s.delistedShare)} |`;
}

const st = (sigs: Sig[], h: HorizonId) => stat(samples(sigs, h));

/** Signals by variant, and the grid variant chosen in-sample (the only grid variant whose out-of-sample results are written). */
function selection(input: ReportInput) {
  const byVariant = new Map<string, Sig[]>();
  for (const s of input.signals) {
    const list = byVariant.get(s.row.variant);
    if (list) list.push(s);
    else byVariant.set(s.row.variant, [s]);
  }
  const of = (variant: string, per?: 'IS' | 'OOS') => (byVariant.get(variant) ?? []).filter((s) => !per || period(s.row.checkMs, input.isEndMs) === per);
  const gridIds = [...byVariant.keys()].filter((v) => v.startsWith('grid:')).sort();
  const isRows = gridIds.map((variant) => ({ variant, stat4h: st(of(variant, 'IS'), '4h'), stat1h: st(of(variant, 'IS'), '1h') }));
  const base1h = st(of('baseline', 'IS'), '1h');
  const chosen = chooseVariant(isRows, base1h);
  return { byVariant, of, isRows, base1h, chosen };
}

export function renderReport(input: ReportInput): string {
  const buckets = input.buckets ?? DEFAULT_BUCKETS;
  const { byVariant, of, isRows, base1h, chosen } = selection(input);
  const rowsFor = (variant: string, pers: readonly ('IS' | 'OOS')[] = PERIODS) => pers.flatMap((per) => HORIZONS.map((h) => statRow(`\`${variant}\``, per, h, st(of(variant, per), h))));
  const side = input.side === 'long' ? 'Long' : 'Short';
  const out: string[] = [];
  const c = input.coverage;

  out.push(`# Setup backtest: ${side}`, '');
  out.push('## Data and assumptions', '');
  out.push(`- Signals ${date(c.fromMs)} → ${date(c.toMs)}; in-sample to ${date(input.isEndMs)}, out-of-sample after. Commit \`${input.commit}\`.`);
  out.push(`- ${c.symbols} symbols, ${c.delisted} of them delisted inside the data range. Missing files: ${Object.entries(c.missing).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.`);
  out.push(`- ${c.checks} checks. Short-listed coin checks with the crowd n/a: ${c.naCrowd}; with the divergence n/a: ${c.naDiv} (full setup). Signals without an entry bar: ${c.noEntry}. Incomplete windows left out: ${Object.entries(c.incomplete).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}.`);
  out.push(`- Costs: fee ${input.costs.feePct} % and slippage ${input.costs.slipPct} % per side (${(2 * (input.costs.feePct + input.costs.slipPct)).toFixed(2)} % round trip), plus funding settled in the window.`);
  out.push('- Approximations:');
  out.push('  1. Timing: live checks every 5 s; the backtest sees a setup only at the next 15-minute boundary, so entries can be up to 15 minutes late, and ranks are taken at 15-minute points.');
  out.push('  2. Ratio publication: a long/short point counts as available 5 minutes after its timestamp (ruling of 2026-11-20); the live scanner asks for a new hourly point at the same time. If Binance publishes sooner, live can see a 5m point up to 5 minutes earlier.');
  out.push('  3. Hourly ratio points: verified live on 2026-11-18 (the on-the-hour 5-minute snapshot, 4-decimal shares); not an approximation.');
  out.push("  4. Funding text: condition 4's funding text is left out; funding never decides the condition.");
  out.push(`- Rows with fewer than 30 signals say "too few to judge". Day mean = each day's signals averaged first.`, '');

  out.push('## Full setup vs baseline', '', STAT_HEAD, ...rowsFor('full'), ...rowsFor('baseline'), '');

  out.push('## Ablation', '', 'Each `dropN` treats condition N as always held (drop1 also lifts the short-list cap).', '', STAT_HEAD);
  for (const v of ['full', 'drop1', 'drop2', 'drop3', 'drop4', 'drop5']) out.push(...rowsFor(v));
  out.push('', '| Variant | Period | Δ day mean 1h | Δ 4h | Δ 24h |', '|---|---|---:|---:|---:|');
  for (const v of ['drop1', 'drop2', 'drop3', 'drop4', 'drop5'])
    for (const per of PERIODS) {
      const cells = HORIZONS.map((h) => {
        const a = st(of(v, per), h);
        const b = st(of('full', per), h);
        return a.tooFew || b.tooFew ? 'too few to judge' : pct(a.dayMean - b.dayMean);
      });
      out.push(`| \`${v}\` | ${per} | ${cells.join(' | ')} |`);
    }
  out.push('');

  out.push('## Threshold grid', '', `In-sample only. Chosen by the highest 4h day mean (≥ 30 signals, ≥ 15 days) whose 1h day mean is not below the baseline's (${pct(base1h.dayMean)}).`, '');
  out.push('| Variant | Period | Signals | Days | 4h day mean | 4h 95 % CI | 1h day mean |', '|---|---|---:|---:|---:|---|---:|');
  const rank = (s: Stat) => (Number.isFinite(s.dayMean) ? s.dayMean : -Infinity);
  for (const r of [...isRows].sort((a, b) => rank(b.stat4h) - rank(a.stat4h) || (a.variant < b.variant ? -1 : 1))) {
    const s = r.stat4h;
    const cells = s.tooFew ? 'too few to judge | | ' : `${pct(s.dayMean)} | ${pct(s.ci95[0])} … ${pct(s.ci95[1])} | ${r.stat1h.tooFew ? 'too few to judge' : pct(r.stat1h.dayMean)}`;
    out.push(`| \`${r.variant}\` | IS | ${s.n} | ${s.days} | ${cells} |`);
  }
  out.push('', chosen ? `Chosen: \`${chosen}\`. Out-of-sample, judged once, beside the full setup:` : 'Chosen: none (no variant met the rule). Out-of-sample of the full setup:', '', STAT_HEAD);
  out.push(...(chosen ? rowsFor(chosen, ['OOS']) : []), ...rowsFor('full', ['OOS']), '');

  const focus = chosen && chosen !== 'full' ? ['full', chosen] : ['full'];
  out.push('## Horizons and stops', '', 'Out-of-sample. MAE of winners (net > 0) suggests a stop distance.', '', STAT_HEAD);
  for (const v of focus) out.push(...rowsFor(v, ['OOS']));
  out.push('', '| Variant | Horizon | Winners | MAE p50 | MAE p75 | MAE p90 |', '|---|---|---:|---:|---:|---:|');
  for (const v of focus)
    for (const h of HORIZONS) {
      const maes = samples(of(v, 'OOS'), h).filter((s) => s.netPct > 0).map((s) => s.maePct);
      // MAE is ≤ 0: the 90th percentile of the loss is the 10 % quantile.
      if (maes.length < MIN_SIGNALS) out.push(`| \`${v}\` | ${h} | ${maes.length} | too few to judge | | |`);
      else out.push(`| \`${v}\` | ${h} | ${maes.length} | ${pct(quantile(maes, 0.5))} | ${pct(quantile(maes, 0.25))} | ${pct(quantile(maes, 0.1))} |`);
    }
  out.push('');

  const filters: { name: string; label: (r: Readings) => string }[] = [
    { name: 'BTC regime', label: (r) => r.btc },
    { name: 'OI change 24h %', label: (r) => bucket(buckets.oi, r.oiChgPct) },
    { name: 'Taker ratio 1h', label: (r) => bucket(buckets.taker, r.takerMean) },
    { name: 'Distance from daily open %', label: (r) => bucket(buckets.dist, r.dayOpenDistPct) },
  ];
  out.push('## Filters', '', 'Buckets judged in-sample at 4h; kept buckets (≥ 30 signals, day mean at least the variant\'s own) then compared out-of-sample.', '');
  for (const v of focus) {
    const isAll = st(of(v, 'IS'), '4h');
    for (const f of filters) {
      const groups = new Map<string, Sig[]>();
      for (const s of of(v, 'IS')) {
        const key = f.label(s.readings);
        groups.set(key, [...(groups.get(key) ?? []), s]);
      }
      const isBy = new Map([...groups.entries()].sort().map(([k, sigs]) => [k, st(sigs, '4h')] as const));
      const kept = keptBuckets(isBy, isAll);
      out.push(`### \`${v}\` · ${f.name}`, '', STAT_HEAD);
      for (const [k, s] of isBy) out.push(statRow(k, 'IS', '4h', s));
      const oos = of(v, 'OOS');
      out.push(statRow('all signals', 'OOS', '4h', st(oos, '4h')));
      out.push(statRow(`kept: ${kept.join(', ') || 'none'}`, 'OOS', '4h', st(oos.filter((s) => kept.includes(f.label(s.readings))), '4h')), '');
    }
  }

  out.push('## Robustness', '', 'Out-of-sample by calendar quarter and by BTC regime.', '', STAT_HEAD);
  for (const v of focus) {
    const oos = of(v, 'OOS');
    const groups = new Map<string, Sig[]>();
    for (const s of oos) for (const key of [quarter(s.row.checkMs), `BTC ${s.readings.btc}`]) groups.set(key, [...(groups.get(key) ?? []), s]);
    for (const [k, sigs] of [...groups.entries()].sort()) for (const h of HORIZONS) out.push(statRow(`\`${v}\` ${k}`, 'OOS', h, st(sigs, h)));
  }
  out.push('');
  return out.join('\n');
}

const csvCell = (v: unknown): string => {
  const s = v == null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const CSV_HEAD = [
  'variant', 'side', 'symbol', 'check_time', 'period', 'quarter', 'btc_regime', 'oi_chg_pct', 'taker_mean', 'day_open_dist_pct', 'div_key',
  'horizon', 'entry_time', 'entry', 'exit_time', 'exit', 'held_min', 'gross_pct', 'funding_pct', 'net_pct', 'mfe_pct', 'mae_pct', 'delisted', 'incomplete',
  ...[1, 2, 3, 4, 5].flatMap((k) => [`c${k}_held`, `c${k}_text`]),
];

/**
 * One line per signal and horizon (one "no entry" line for a signal without an entry bar).
 * In-sample signals of every variant; out-of-sample signals only of the chosen grid variant and
 * the baseline, so the other variants' out-of-sample results are never written (no grid snooping).
 * Line by line: the whole file can be longer than a string may be.
 */
export function* signalsCsvLines(input: ReportInput): Generator<string> {
  const { chosen } = selection(input);
  const oosShown = new Set(['baseline', ...(chosen ? [chosen] : [])]);
  yield CSV_HEAD.join(',');
  for (const s of input.signals) {
    const r = s.row;
    if (period(r.checkMs, input.isEndMs) === 'OOS' && !oosShown.has(r.variant)) continue;
    const head = [r.variant, r.side, r.symbol, time(r.checkMs), period(r.checkMs, input.isEndMs), quarter(r.checkMs), s.readings.btc, s.readings.oiChgPct, s.readings.takerMean, s.readings.dayOpenDistPct, r.divKey];
    const conds = [0, 1, 2, 3, 4].flatMap((k) => [r.conditions[k]?.held, r.conditions[k]?.text]);
    const outs: (Outcome | null)[] = s.outcomes ?? [null];
    for (const o of outs) {
      const body = o
        ? [o.horizon, time(o.entryMs), o.entry, time(o.exitMs), o.exit, o.heldMin, o.grossPct, o.fundingPct, o.netPct, o.mfePct, o.maePct, o.delisted, o.incomplete]
        : ['no entry', '', '', '', '', '', '', '', '', '', '', '', ''];
      yield [...head, ...body, ...conds].map(csvCell).join(',');
    }
  }
}
