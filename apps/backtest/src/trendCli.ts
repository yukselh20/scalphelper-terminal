import { execSync, fork } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cache } from './cache';
import { DAY_MS, dayOf } from './keys';
import { selectUniverse, simulate, type Mode, type SimResult } from './trend';
import type { ContractInfo, DaySegment } from './trendData';
import { AXIS, COST_RATE, FROM_DAY, loadCoin, renderTrend, TO_DAY, TOP_N, type Coin } from './trendRun';

// `npm run trend -w @scalphelper/backtest -- check|run`: trial 2 of docs/trials.md, from the download
// cache only (nothing here can reach the network). `check` loads everything and prints data coverage
// without computing a return. `run` is meant to be used once.

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const cacheRoot = join(repoRoot, '.cache', 'backtest');
/** Parsing 19,000 files takes minutes in one process; each shard holds the 80 MB manifest, so not many more. */
const SHARDS = 6;

function loadShard(shard: number): DaySegment[] {
  const json = (name: string) => JSON.parse(readFileSync(join(cacheRoot, name), 'utf8'));
  const infos = new Map((json('exchangeInfo.json') as { symbols: (ContractInfo & { symbol: string })[] }).symbols.map((s) => [s.symbol, s]));
  const cache = new Cache(cacheRoot);
  return (json('universe.json') as Coin[]).filter((_, i) => i % SHARDS === shard).flatMap((c) => loadCoin(cache, c, infos.get(c.binance)));
}

function loadAll(): Promise<DaySegment[]> {
  const shards = Array.from({ length: SHARDS }, (_, i) =>
    new Promise<DaySegment[]>((resolve, reject) => {
      const child = fork(fileURLToPath(import.meta.url), ['shard', String(i)], { serialization: 'advanced' });
      let got: DaySegment[] | undefined;
      child.on('message', (m) => (got = m as DaySegment[]));
      child.on('error', reject);
      child.on('exit', (code) => (got && code === 0 ? resolve(got) : reject(new Error(`shard ${i} exited with ${code}`))));
    }),
  );
  return Promise.all(shards).then((s) => s.flat().sort((a, b) => (a.binance < b.binance ? -1 : a.binance > b.binance ? 1 : a.startMs - b.startMs)));
}

const date = (day: number) => dayOf(AXIS.startMs + day * DAY_MS);

const command = process.argv[2];
if (command === 'shard') {
  const segments = loadShard(Number(process.argv[3]));
  process.send!(segments, () => process.disconnect?.());
} else if (command === 'check') {
  const segments = await loadAll();
  console.log(`${segments.length} segments of ${new Set(segments.map((s) => s.binance)).size} coins`);
  for (let d = FROM_DAY; d <= TO_DAY; d++) {
    if (!date(d).endsWith('-01')) continue;
    const u = selectUniverse(segments, d, AXIS.startMs, TOP_N);
    console.log(date(d), u.length, u.map((s) => s.binance.replace('USDT', '')).join(' '));
  }
} else if (command === 'run') {
  const segments = await loadAll();
  const go = (mode: Mode): SimResult => simulate(segments, { axis: AXIS, fromDay: FROM_DAY, toDay: TO_DAY, costRate: COST_RATE, mode, topN: TOP_N });
  const runs = { long: go('long'), always: go('always'), longShort: go('longShort') };
  const commit = execSync('git rev-parse --short HEAD', { cwd: repoRoot }).toString().trim();
  const dir = join(repoRoot, 'backtest-out', `${new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}-trend`);
  mkdirSync(dir, { recursive: true });
  const report = renderTrend(runs, commit);
  writeFileSync(join(dir, 'report.md'), report);
  const rows = runs.long.days.map((d, i) => [date(d.day), d.ret, runs.always.days[i]!.ret, runs.longShort.days[i]!.ret, d.gross, d.turnover, d.held.join(' ')].join(','));
  writeFileSync(join(dir, 'daily.csv'), `date,strategy,benchmark,long_short,strategy_gross,strategy_turnover,strategy_held\n${rows.join('\n')}\n`);
  console.log(`${report}\nWritten to ${dir}`);
} else {
  console.error('Usage: npm run trend -w @scalphelper/backtest -- check|run');
  process.exitCode = 1;
}
