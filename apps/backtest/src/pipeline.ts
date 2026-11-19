import { toBinanceSymbol } from '@scalphelper/shared';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cache } from './cache';
import { candidateDays } from './candidates';
import { dataType, downloadAll, estimate } from './download';
import { btcRegime, dayOpenDistPct, DEFAULT_BUCKETS, oiChangePct, type BucketSpec, type Readings } from './filters';
import { CoinHistory } from './history';
import { DAY_MS, fundingKey, KLINES_PREFIX, kline15mPrefix, klineKey, metricsKey, monthEndMs, monthInKey, monthOf, monthsBetween, monthStartMs } from './keys';
import { listKeys, listPrefixes, type Fetcher } from './listing';
import { CHECK_MS, MarketTimeline } from './market';
import { outcomes, type Costs, type Outcome } from './outcomes';
import type { KlineCols } from './parse';
import { replay, type SignalRow } from './replay';
import { renderReport, signalsCsv, type Coverage, type ReportInput } from './report';
import { concatCols, DataStore } from './store';
import { buildUniverse, type UniverseSymbol } from './universe';
import { DEFAULT_GRID, variantsFor, type GridSpec } from './variants';

export interface PipelineDeps {
  fetch: Fetcher;
  /** Cache root (`.cache/backtest`). */
  root: string;
  /** Run outputs (`backtest-out`). */
  outDir: string;
  now(): number;
  log(msg: string): void;
  confirm(msg: string): Promise<boolean>;
  /** The git commit the run was made from. */
  commit: string;
}

export const EXCHANGE_INFO_URL = 'https://fapi.binance.com/fapi/v1/exchangeInfo';
const TRADFI_FILE = new URL('../tradfi-symbols.json', import.meta.url);
/** Rough zip sizes per data type, for the estimate before a download. */
const PER_FILE_BYTES: Record<string, number> = { 'klines/15m': 120e3, 'klines/1h': 35e3, 'klines/4h': 10e3, 'klines/1m': 1.8e6, metrics: 12e3, fundingRate: 3e3 };
/** Months of 4h history before a candidate day (499 bars ≈ 83 days). */
const WARMUP_DAYS = 90;
const REPLAY_LEAD_MS = 7 * DAY_MS;

interface Opts {
  command: string;
  side: 'long' | 'short';
  stage?: string;
  run?: string;
  from: string;
  to?: string;
  signalsFrom: string;
  isEnd: string;
  costs: Costs;
  concurrency: number;
  offline: boolean;
  yes: boolean;
  relist: boolean;
  grid: GridSpec;
  buckets: BucketSpec;
}

/** `candidates-<side>.json`: the coin-days to fetch, and the grid they were picked for. */
interface CandidatesFile {
  grid: GridSpec;
  days: Record<string, string[]>;
}

interface Sym extends UniverseSymbol {
  firstMonth: string;
  lastMonth: string;
}

const USAGE = `Usage: npm run backtest -- <command> [options]
  symbols                       list the universe (one exchangeInfo request unless --offline)
  download --stage base|candidates|outcomes
  prepare --side long|short     candidate coin-days from the 15m data
  run --side long|short         replay every variant, write signals
  report [--run <id>]           outcomes, filters, report.md and signals.csv
  all --side long|short         every stage in order
Options: --from 2021-09 --to <latest> --signals-from 2022-01-01 --is-end 2025-06 --fee 0.05 --slippage 0.02
  --concurrency 8 --offline --yes --relist --grid-topn 5,10,20 --grid-volume strict,default,loose
  --grid-percentile 1,0 --grid-tf 4h,1h --grid-hidden 1,0 --buckets-oi -5,5 --buckets-taker 0.9,1.1 --buckets-dist 5,15,30`;

const FLAGS = new Set(['offline', 'yes', 'relist']);
function parseOpts(argv: string[]): Opts {
  const [command = '', ...rest] = argv;
  const raw: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) throw new Error(`unexpected argument ${a}`);
    const name = a.slice(2);
    if (FLAGS.has(name)) raw[name] = 'true';
    else {
      const value = rest[++i];
      if (value === undefined) throw new Error(`--${name} needs a value`);
      raw[name] = value;
    }
  }
  const nums = (s: string) => s.split(',').map(Number);
  const side = raw.side ?? 'long';
  if (side !== 'long' && side !== 'short') throw new Error('--side is long or short');
  const grid: GridSpec = {
    topN: raw['grid-topn'] ? nums(raw['grid-topn']) : DEFAULT_GRID.topN,
    volume: raw['grid-volume'] ? raw['grid-volume'].split(',').map((n) => DEFAULT_GRID.volume.find((v) => v.name === n) ?? fail(`unknown volume level ${n}`)) : DEFAULT_GRID.volume,
    percentile: raw['grid-percentile'] ? nums(raw['grid-percentile']).map(Boolean) : DEFAULT_GRID.percentile,
    divTf: raw['grid-tf'] ? (raw['grid-tf'].split(',') as GridSpec['divTf']) : DEFAULT_GRID.divTf,
    hidden: raw['grid-hidden'] ? nums(raw['grid-hidden']).map(Boolean) : DEFAULT_GRID.hidden,
  };
  return {
    command,
    side,
    ...(raw.stage ? { stage: raw.stage } : {}),
    ...(raw.run ? { run: raw.run } : {}),
    from: raw.from ?? '2021-09',
    ...(raw.to ? { to: raw.to } : {}),
    signalsFrom: raw['signals-from'] ?? '2022-01-01',
    isEnd: raw['is-end'] ?? '2025-06',
    costs: { feePct: Number(raw.fee ?? 0.05), slipPct: Number(raw.slippage ?? 0.02) },
    concurrency: Number(raw.concurrency ?? 8),
    offline: raw.offline === 'true',
    yes: raw.yes === 'true',
    relist: raw.relist === 'true',
    grid,
    buckets: {
      oi: raw['buckets-oi'] ? nums(raw['buckets-oi']) : DEFAULT_BUCKETS.oi,
      taker: raw['buckets-taker'] ? nums(raw['buckets-taker']) : DEFAULT_BUCKETS.taker,
      dist: raw['buckets-dist'] ? nums(raw['buckets-dist']) : DEFAULT_BUCKETS.dist,
    },
  };
}
function fail(msg: string): never {
  throw new Error(msg);
}

const readJson = <T>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null);
function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

async function pool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, async () => {
    while (next < items.length) await fn(items[next++]!);
  }));
}

class Pipeline {
  readonly cache: Cache;
  readonly store: DataStore;

  constructor(
    readonly deps: PipelineDeps,
    readonly opts: Opts,
  ) {
    this.cache = new Cache(deps.root);
    this.store = new DataStore(this.cache);
  }

  private path = (name: string) => join(this.deps.root, name);

  /** Bucket listings are cached in `listings.json`; `--relist` asks again. */
  private async listed(prefix: string, kind: 'prefixes' | 'keys'): Promise<string[]> {
    const file = this.path('listings.json');
    const all = readJson<Record<string, string[]>>(file) ?? {};
    if (!this.opts.relist && all[prefix]) return all[prefix]!;
    all[prefix] = kind === 'prefixes' ? await listPrefixes(this.deps.fetch, prefix) : await listKeys(this.deps.fetch, prefix);
    writeJson(file, all);
    return all[prefix]!;
  }

  async symbols(): Promise<Sym[]> {
    const folders = await this.listed(KLINES_PREFIX, 'prefixes');
    let info: unknown = readJson(this.path('exchangeInfo.json'));
    if (!this.opts.offline) {
      const res = await this.deps.fetch(EXCHANGE_INFO_URL);
      if (res.status !== 200) throw new Error(`exchangeInfo answered ${res.status}`);
      info = JSON.parse(new TextDecoder().decode(res.body));
      writeJson(this.path('exchangeInfo.json'), info);
    }
    const tradfi = existsSync(TRADFI_FILE) ? (JSON.parse(readFileSync(TRADFI_FILE, 'utf8')) as string[]) : [];
    const universe = buildUniverse(folders, tradfi, info ?? null);
    // One listing per symbol (cached): which months of 15m klines exist.
    const allKeys = readJson<Record<string, string[]>>(this.path('listings.json')) ?? {};
    const missing = universe.filter((s) => this.opts.relist || !allKeys[kline15mPrefix(s.binance)]);
    const fetched: Record<string, string[]> = {};
    await pool(missing, this.opts.concurrency, async (s) => {
      fetched[kline15mPrefix(s.binance)] = await listKeys(this.deps.fetch, kline15mPrefix(s.binance));
    });
    if (missing.length > 0) writeJson(this.path('listings.json'), { ...(readJson<Record<string, string[]>>(this.path('listings.json')) ?? {}), ...fetched });
    const listings = { ...allKeys, ...fetched };
    const out: Sym[] = [];
    for (const s of universe) {
      const months = (listings[kline15mPrefix(s.binance)] ?? []).map(monthInKey).filter((m): m is string => m !== null).sort();
      if (months.length > 0) out.push({ ...s, firstMonth: months[0]!, lastMonth: months.at(-1)! });
    }
    writeJson(this.path('universe.json'), out);
    this.deps.log(`Universe: ${out.length} USDT perpetuals (${out.filter((s) => s.kind === 'tradfi').length} TradFi).`);
    return out;
  }

  universe(): Sym[] {
    const u = readJson<Sym[]>(this.path('universe.json'));
    if (!u) throw new Error('no universe yet: run `symbols` first');
    return u;
  }

  /** The last month to use: `--to`, or the newest month of BTCUSDT 15m klines. */
  to(): string {
    return this.opts.to ?? this.universe().find((s) => s.binance === 'BTCUSDT')?.lastMonth ?? fail('BTCUSDT is not in the universe');
  }

  private range() {
    const to = this.to();
    const signalsFromMs = Date.parse(`${this.opts.signalsFrom}T00:00:00Z`);
    return { to, signalsFromMs, startMs: signalsFromMs - REPLAY_LEAD_MS, dataEndMs: monthEndMs(to), isEndMs: monthEndMs(this.opts.isEnd) - 1 };
  }

  private life(s: Sym): string[] {
    const from = s.firstMonth > this.opts.from ? s.firstMonth : this.opts.from;
    const to = s.lastMonth < this.to() ? s.lastMonth : this.to();
    return from <= to ? monthsBetween(from, to) : [];
  }

  async download(keys: string[], label: string): Promise<boolean> {
    const todo = [...new Set(keys)].filter((k) => this.cache.state(k) === undefined);
    if (todo.length === 0) {
      this.deps.log(`${label}: everything already cached.`);
      return true;
    }
    if (!this.opts.yes) {
      const e = estimate(todo, PER_FILE_BYTES);
      if (!(await this.deps.confirm(`${label}: download ${e.files} files, about ${(e.bytes / 1e6).toFixed(0)} MB?`))) return false;
    }
    const r = await downloadAll(todo, { fetch: this.deps.fetch, cache: this.cache, concurrency: this.opts.concurrency, log: this.deps.log });
    this.deps.log(`${label}: ${r.ok} downloaded, ${r.missing} not in the bucket, ${r.failed.length} failed.`);
    for (const k of r.failed.slice(0, 20)) this.deps.log(`  failed: ${k}`);
    return r.failed.length === 0;
  }

  baseKeys(): string[] {
    const keys: string[] = [];
    for (const s of this.universe())
      for (const m of this.life(s)) {
        keys.push(klineKey(s.binance, '15m', m), fundingKey(s.binance, m));
        if (s.binance === 'BTCUSDT') keys.push(klineKey(s.binance, '1h', m), klineKey(s.binance, '4h', m));
      }
    return keys;
  }

  private timeline(): MarketTimeline {
    return new MarketTimeline(this.universe(), this.store.m15);
  }

  prepare(): void {
    const { startMs, dataEndMs } = this.range();
    const days = candidateDays(this.timeline(), startMs, dataEndMs - CHECK_MS, this.opts.side, Math.max(...this.opts.grid.topN), DEFAULT_GRID.volume.find((v) => v.name === 'default')!);
    const file: CandidatesFile = { grid: this.opts.grid, days: Object.fromEntries([...days].map(([id, set]) => [id, [...set].sort()])) };
    writeJson(this.path(`candidates-${this.opts.side}.json`), file);
    this.deps.log(`Candidates (${this.opts.side}): ${days.size} coins, ${[...days.values()].reduce((n, s) => n + s.size, 0)} coin-days.`);
  }

  /** The prepared candidates; their grid must be the one asked for now, or its data was never fetched. */
  private candidates(): Record<string, string[]> {
    const file = readJson<CandidatesFile>(this.path(`candidates-${this.opts.side}.json`)) ?? fail('no candidates yet: run `prepare` first');
    if (JSON.stringify(file.grid) !== JSON.stringify(this.opts.grid))
      fail(`the grid options differ from the ones \`prepare\` used (${JSON.stringify(file.grid)}); run \`prepare\` and \`download --stage candidates\` again with the same options`);
    return file.days;
  }

  candidateKeys(): string[] {
    const cand = this.candidates();
    const life = new Map(this.universe().map((s) => [s.id, new Set(this.life(s))]));
    const keys: string[] = [];
    for (const [id, days] of Object.entries(cand)) {
      const b = toBinanceSymbol(id);
      const months = new Set<string>();
      for (const d of days) {
        keys.push(metricsKey(b, d));
        const t = Date.parse(`${d}T00:00:00Z`);
        for (const m of monthsBetween(monthOf(t - WARMUP_DAYS * DAY_MS), monthOf(t))) if (life.get(id)?.has(m)) months.add(m);
      }
      for (const m of months) keys.push(klineKey(b, '1h', m), klineKey(b, '4h', m));
    }
    return keys;
  }

  private newRunId(): string {
    const stamp = new Date(this.deps.now()).toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    let id = `${stamp}-${this.opts.side}`;
    for (let k = 2; existsSync(join(this.deps.outDir, id)); k++) id = `${stamp}-${this.opts.side}-${k}`;
    return id;
  }

  latestRun(): string {
    if (this.opts.run) return this.opts.run;
    const runs = existsSync(this.deps.outDir) ? readdirSync(this.deps.outDir).filter((d) => d.endsWith(`-${this.opts.side}`) || d.includes(`-${this.opts.side}-`)).sort() : [];
    return runs.at(-1) ?? fail(`no ${this.opts.side} run yet: run \`run\` first`);
  }

  run(argv: string[]): string {
    this.candidates();
    const id = this.newRunId();
    const dir = join(this.deps.outDir, id);
    mkdirSync(dir, { recursive: true });
    const { startMs, signalsFromMs, dataEndMs } = this.range();
    const history = new CoinHistory(this.store);
    const lines: string[] = [];
    const side = this.opts.side;
    const stats = replay(this.timeline(), history, variantsFor(side, this.opts.grid), { startMs, signalsFromMs, toMs: dataEndMs - CHECK_MS }, (row, snap) => {
      const t = row.checkMs;
      const m = history.metricsAt(toBinanceSymbol(row.symbol), t);
      const readings: Readings = {
        btc: btcRegime(history.candlesAt('BTCUSDT', '4h', t), snap.rows.find((r) => r.id === 'BTCUSDT_PERP')?.chgPct ?? null),
        oiChgPct: oiChangePct(m.oiNow, m.oi24hAgo),
        takerMean: m.takerMean1h,
        dayOpenDistPct: dayOpenDistPct(side, snap.price(row.symbol), snap.dayOpen(row.symbol)),
      };
      lines.push(JSON.stringify({ row, readings }));
    });
    writeFileSync(join(dir, 'signals.jsonl'), lines.join('\n') + (lines.length ? '\n' : ''));
    writeJson(join(dir, 'run.json'), { id, argv, side, from: this.opts.from, to: this.to(), signalsFrom: this.opts.signalsFrom, isEnd: this.opts.isEnd, costs: this.opts.costs, grid: this.opts.grid, buckets: this.opts.buckets, commit: this.deps.commit, stats });
    this.deps.log(`Run ${id}: ${stats.checks} checks, ${lines.length} signals.`);
    return id;
  }

  private signalsOf(id: string): { row: SignalRow; readings: Readings }[] {
    const text = readFileSync(join(this.deps.outDir, id, 'signals.jsonl'), 'utf8');
    return text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }

  private outcomeMonths(s: Sym, checkMs: number): string[] {
    const months = new Set(this.life(s));
    return [monthOf(checkMs), monthOf(checkMs + 25 * 3_600_000)].filter((m, i, a) => a.indexOf(m) === i && months.has(m));
  }

  outcomeKeys(id: string): string[] {
    const syms = new Map(this.universe().map((s) => [s.id, s]));
    return this.signalsOf(id).flatMap(({ row }) => {
      const s = syms.get(row.symbol);
      return s ? this.outcomeMonths(s, row.checkMs).map((m) => klineKey(s.binance, '1m', m)) : [];
    });
  }

  report(id: string): void {
    const dir = join(this.deps.outDir, id);
    const meta = readJson<{ side: 'long' | 'short'; to: string; isEnd: string; costs: Costs; commit: string; buckets: BucketSpec; stats: { checks: number; naCrowd: number; naDiv: number } }>(join(dir, 'run.json')) ?? fail(`no run ${id}`);
    const universe = this.universe();
    const syms = new Map(universe.map((s) => [s.id, s]));
    const dataEndMs = monthEndMs(meta.to);
    const lastBar = new Map<string, number>();
    const symbolLastMs = (s: Sym) => {
      if (!lastBar.has(s.id)) lastBar.set(s.id, symbolEndMs(s.lastMonth, meta.to, s.lastMonth > meta.to ? null : this.store.m15(s.binance, s.lastMonth)));
      return lastBar.get(s.id)!;
    };
    const signals = this.signalsOf(id);
    const order = signals.map((_, i) => i).sort((a, b) => (signals[a]!.row.symbol < signals[b]!.row.symbol ? -1 : signals[a]!.row.symbol > signals[b]!.row.symbol ? 1 : a - b));
    const results: (Outcome[] | null)[] = new Array(signals.length).fill(null);
    let noEntry = 0;
    const incomplete: Record<string, number> = {};
    for (const i of order) {
      const { row } = signals[i]!;
      const s = syms.get(row.symbol);
      if (!s) continue;
      const months = this.outcomeMonths(s, row.checkMs);
      // 1m months up to the first one missing: a window reaching past them is incomplete.
      const loaded: KlineCols[] = [];
      for (const m of months) {
        const k = this.store.m1(s.binance, m);
        if (!k) break;
        loaded.push(k);
      }
      const m1 = concatCols(loaded);
      const m1EndMs = loaded.length ? monthEndMs(months[loaded.length - 1]!) : monthStartMs(months[0] ?? meta.to);
      const funding = months.flatMap((m) => this.store.funding(s.binance, m));
      const out = outcomes(row.side, row.checkMs, m1, funding, meta.costs, { symbolLastMs: symbolLastMs(s), dataEndMs, m1EndMs });
      if (!out) noEntry++;
      for (const o of out ?? []) if (o.incomplete) incomplete[o.horizon] = (incomplete[o.horizon] ?? 0) + 1;
      results[i] = out;
    }
    const missing: Record<string, number> = {};
    for (const k of this.cache.keysIn('missing')) missing[dataType(k)] = (missing[dataType(k)] ?? 0) + 1;
    const coverage: Coverage = {
      symbols: universe.length,
      // Delisted inside the data range: symbols that had stopped before it never enter the replay.
      delisted: universe.filter((s) => this.life(s).length > 0 && symbolLastMs(s) < dataEndMs).length,
      fromMs: Date.parse(`${this.opts.signalsFrom}T00:00:00Z`),
      toMs: dataEndMs,
      missing,
      checks: meta.stats.checks,
      naCrowd: meta.stats.naCrowd,
      naDiv: meta.stats.naDiv,
      noEntry,
      incomplete,
    };
    const input: ReportInput = {
      side: meta.side,
      signals: signals.map((s, i) => ({ row: s.row, readings: s.readings, outcomes: results[i]! })),
      coverage,
      costs: meta.costs,
      isEndMs: monthEndMs(meta.isEnd) - 1,
      commit: meta.commit,
      buckets: meta.buckets,
    };
    writeFileSync(join(dir, 'report.md'), renderReport(input));
    writeFileSync(join(dir, 'signals.csv'), signalsCsv(input));
    this.deps.log(`Report written: ${join(dir, 'report.md')}`);
  }
}

/** A coin whose last 15m bar closes within this time of the data end still trades at the end. */
const ALIVE_AT_END_MS = 3_600_000;

/**
 * When a symbol's data ends: the close of its last 15m bar, or past the data end (`dataEnd` + 1
 * day) when it trades on to the end of month `to`. A coin delisted inside the last month ends at
 * its last bar like any other.
 */
export function symbolEndMs(lastMonth: string, to: string, last15m: KlineCols | null): number {
  const dataEndMs = monthEndMs(to);
  if (lastMonth > to) return dataEndMs + DAY_MS;
  const close = last15m && last15m.openMs.length ? last15m.openMs[last15m.openMs.length - 1]! + 15 * 60_000 : monthStartMs(lastMonth);
  return lastMonth === to && close >= dataEndMs - ALIVE_AT_END_MS ? dataEndMs + DAY_MS : close;
}

/** Runs one CLI command; returns the exit code. */
export async function runCommand(argv: string[], deps: PipelineDeps): Promise<number> {
  let opts: Opts;
  try {
    opts = parseOpts(argv);
  } catch (err) {
    deps.log(`${(err as Error).message}\n${USAGE}`);
    return 2;
  }
  const p = new Pipeline(deps, opts);
  try {
    switch (opts.command) {
      case 'symbols':
        await p.symbols();
        return 0;
      case 'download': {
        const keys = opts.stage === 'base' ? p.baseKeys() : opts.stage === 'candidates' ? p.candidateKeys() : opts.stage === 'outcomes' ? p.outcomeKeys(p.latestRun()) : null;
        if (!keys) throw new Error('--stage is base, candidates or outcomes');
        return (await p.download(keys, `download ${opts.stage}`)) ? 0 : 1;
      }
      case 'prepare':
        p.prepare();
        return 0;
      case 'run':
        p.run(argv);
        return 0;
      case 'report':
        p.report(p.latestRun());
        return 0;
      case 'all': {
        await p.symbols();
        if (!(await p.download(p.baseKeys(), 'download base'))) return 1;
        p.prepare();
        if (!(await p.download(p.candidateKeys(), 'download candidates'))) return 1;
        const id = p.run(argv);
        if (!(await p.download(p.outcomeKeys(id), 'download outcomes'))) return 1;
        p.report(id);
        return 0;
      }
      default:
        deps.log(USAGE);
        return 2;
    }
  } catch (err) {
    deps.log(`Error: ${(err as Error).message}`);
    return 1;
  }
}
