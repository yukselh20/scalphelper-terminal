import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCommand, symbolEndMs } from './pipeline';
import { cols } from './testKlines';
import { fakeBinance } from './testBucket';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'bt-pipe-'));
  dirs.push(dir);
  const fake = fakeBinance();
  const deps = (confirm = true) => ({ fetch: fake.fetch, root: join(dir, 'cache'), outDir: join(dir, 'out'), now: () => Date.UTC(2026, 10, 18, 9, 30), log: () => {}, confirm: async () => confirm, commit: 'test123' });
  return { dir, fake, deps };
}
const RANGE = ['--from', '2023-01', '--to', '2023-02', '--signals-from', '2023-01-10', '--is-end', '2023-01'];
const ONE_GRID = ['--grid-topn', '10', '--grid-volume', 'default', '--grid-percentile', '1', '--grid-tf', '4h', '--grid-hidden', '1'];

describe('runCommand', () => {
  it('all: downloads, replays and writes the report, signals and run files; a second run fetches nothing new', async () => {
    const { fake, deps } = setup();
    expect(await runCommand(['all', '--side', 'long', '--yes', ...RANGE, ...ONE_GRID], deps())).toBe(0);
    const out = deps().outDir;
    const runs = readdirSync(out);
    expect(runs).toEqual(['20261118-0930-long']);
    for (const f of ['report.md', 'signals.csv', 'run.json', 'signals.jsonl']) expect(existsSync(join(out, runs[0]!, f))).toBe(true);
    const report = readFileSync(join(out, runs[0]!, 'report.md'), 'utf8');
    expect(report).toContain('13 symbols, 1 of them delisted');
    expect(report).toContain('Commit `test123`');
    const csv = readFileSync(join(out, runs[0]!, 'signals.csv'), 'utf8').trim().split('\n');
    expect(csv.length).toBeGreaterThan(10);
    expect(fake.calls.exchangeInfo).toBe(1);

    const before = { ...fake.calls };
    expect(await runCommand(['all', '--side', 'long', '--yes', '--offline', ...RANGE, ...ONE_GRID], { ...deps(), now: () => Date.UTC(2026, 10, 18, 10, 0) })).toBe(0);
    expect(fake.calls).toEqual(before);
  }, 180_000);

  it('symbols without --offline asks exchangeInfo once; with --offline never', async () => {
    const { fake, deps } = setup();
    await runCommand(['symbols', ...RANGE], deps());
    expect(fake.calls.exchangeInfo).toBe(1);
    await runCommand(['symbols', '--offline', ...RANGE], deps());
    expect(fake.calls.exchangeInfo).toBe(1);
  });

  it('a download without --yes that is not confirmed downloads nothing and exits 1', async () => {
    const { fake, deps } = setup();
    await runCommand(['symbols', ...RANGE], deps());
    expect(await runCommand(['download', '--stage', 'base', ...RANGE], deps(false))).toBe(1);
    expect(fake.calls.data).toBe(0);
  });

  it('run with grid options other than prepare used stops with an error', async () => {
    const { deps } = setup();
    const logs: string[] = [];
    const d = { ...deps(), log: (m: string) => void logs.push(m) };
    await runCommand(['symbols', ...RANGE], d);
    expect(await runCommand(['download', '--stage', 'base', '--yes', ...RANGE], d)).toBe(0);
    expect(await runCommand(['prepare', '--side', 'long', ...RANGE, ...ONE_GRID], d)).toBe(0);
    const wider = ONE_GRID.map((a) => (a === '10' ? '20' : a));
    expect(await runCommand(['run', '--side', 'long', ...RANGE, ...wider], d)).toBe(1);
    expect(logs.at(-1)).toMatch(/grid options differ/);
    expect(await runCommand(['download', '--stage', 'candidates', '--yes', ...RANGE, ...wider], d)).toBe(1);
    expect(existsSync(d.outDir)).toBe(false);
  }, 120_000);

  it('an unknown command prints the usage and exits 2', async () => {
    const { deps } = setup();
    expect(await runCommand(['frobnicate'], deps())).toBe(2);
  });
});

describe('symbolEndMs', () => {
  const bars = (lastOpen: number) => cols([{ t: lastOpen - 15 * 60_000, o: 1, c: 1 }, { t: lastOpen, o: 1, c: 1 }]);
  const dataEnd = Date.UTC(2026, 10, 1);

  it('a coin delisted inside the last data month ends at its last bar', () => {
    const last = Date.UTC(2026, 9, 10, 12, 0);
    expect(symbolEndMs('2026-10', '2026-10', bars(last))).toBe(last + 15 * 60_000);
  });

  it('a coin trading to the end of the last month is still trading', () => {
    expect(symbolEndMs('2026-10', '2026-10', bars(dataEnd - 15 * 60_000))).toBeGreaterThan(dataEnd);
    expect(symbolEndMs('2026-11', '2026-10', null)).toBeGreaterThan(dataEnd);
  });

  it('a coin whose files stop before the last month ends at its last bar', () => {
    const last = Date.UTC(2025, 2, 3, 8, 45);
    expect(symbolEndMs('2025-03', '2026-10', bars(last))).toBe(last + 15 * 60_000);
  });
});
