import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Cache } from './cache';
import { monthOf } from './keys';
import { outcomes } from './outcomes';
import { runCommand } from './pipeline';
import { concatCols, DataStore } from './store';
import { fakeBinance } from './testBucket';

// The Short side end to end. Its own file, so it runs beside the (equally slow) Long one.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const RANGE = ['--from', '2023-01', '--to', '2023-02', '--signals-from', '2023-01-10', '--is-end', '2023-01'];
const ONE_GRID = ['--grid-topn', '10', '--grid-volume', 'default', '--grid-percentile', '1', '--grid-tf', '4h', '--grid-hidden', '1'];

describe('runCommand, short', () => {
  it('all --side short: losers on a red day, returns, funding and MFE/MAE signed for the short', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bt-short-'));
    dirs.push(root);
    const deps = { fetch: fakeBinance().fetch, root: join(root, 'cache'), outDir: join(root, 'out'), now: () => Date.UTC(2026, 10, 18, 9, 30), log: () => {}, confirm: async () => true, commit: 'test123' };
    expect(await runCommand(['all', '--side', 'short', '--yes', ...RANGE, ...ONE_GRID], deps)).toBe(0);
    const dir = join(deps.outDir, '20261118-0930-short');
    expect(JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))).toMatchObject({ side: 'short', from: '2023-01', to: '2023-02' });
    expect(readFileSync(join(dir, 'report.md'), 'utf8')).toContain('# Setup backtest: Short');
    const [head, ...lines] = readFileSync(join(dir, 'signals.csv'), 'utf8').trim().split('\n');
    const names = head!.split(',');
    // The condition texts (quoted commas) come after every column read here.
    const rows = lines.map((l) => Object.fromEntries(l.split(',').slice(0, names.indexOf('c1_held')).map((v, i) => [names[i]!, v])));
    // The delisted coin has no funding file for the settlement at its last minute.
    const done = rows.filter((r) => r.incomplete === 'false' && r.delisted === 'false');
    expect(done.length).toBeGreaterThan(10);
    let paid = 0;
    for (const r of done) {
      expect(r.side).toBe('short');
      const n = (k: string) => Number(r[k]);
      const settled = Math.floor(Date.parse(`${r.exit_time!.replace(' ', 'T')}Z`) / 28_800_000) - Math.floor(Date.parse(`${r.entry_time!.replace(' ', 'T')}Z`) / 28_800_000);
      expect(n('gross_pct')).toBeCloseTo(((n('entry') - n('exit')) / n('entry')) * 100, 8);
      // The bucket's funding is +0.01 % every 8 h: a short receives it.
      expect(n('funding_pct')).toBeCloseTo(-0.01 * settled, 8);
      expect(n('net_pct')).toBeCloseTo(n('gross_pct') - 0.14 + 0.01 * settled, 8);
      expect(n('mfe_pct')).toBeGreaterThanOrEqual(n('gross_pct'));
      expect(n('mae_pct')).toBeLessThanOrEqual(Math.min(0, n('gross_pct')));
      paid += settled;
    }
    expect(paid).toBeGreaterThan(0);

    // Every row's prices are those of 1m arrays built for that signal alone (the report reuses them
    // between signals), windows running from January into February included.
    const store = new DataStore(new Cache(deps.root));
    const far = Date.UTC(2100, 0, 1);
    const crossing = new Set<string>();
    const utc = (s: string) => Date.parse(`${s.replace(' ', 'T')}Z`);
    for (const r of rows) {
      const t = utc(r.check_time!);
      const symbol = r.symbol!.replace('_PERP', '');
      const months = [...new Set([monthOf(t), monthOf(t + 25 * 3_600_000)])];
      if (months.length === 2) crossing.add(r.horizon!);
      const alone = outcomes('short', t, concatCols(months.map((m) => store.m1(symbol, m))), [], { feePct: 0.05, slipPct: 0.02 }, { symbolLastMs: far, dataEndMs: far })!.find((o) => o.horizon === r.horizon)!;
      expect([r.entry, r.exit, r.held_min, r.gross_pct, r.mfe_pct, r.mae_pct]).toEqual([alone.entry, alone.exit, alone.heldMin, alone.grossPct, alone.mfePct, alone.maePct].map(String));
    }
    expect(crossing).toEqual(new Set(['1h', '4h', '24h']));
    const signals = readFileSync(join(dir, 'signals.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { row: { conditions: { label: string }[] } });
    expect(signals[0]!.row.conditions.map((c) => c.label)).toEqual(['Top loser', 'Volume', 'Daily red', 'Longs majority', 'Divergence 4h']);
  }, 180_000);
});
