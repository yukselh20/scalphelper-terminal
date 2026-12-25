import { strToU8, zipSync } from 'fflate';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Cache } from './cache';
import { klineKey } from './keys';
import type { KlineCols } from './parse';
import { concatCols, DataStore } from './store';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A cache holding 1m files of 50 bars for AUSDT (January to March; April is missing) and BUSDT (January). */
function cache(): Cache {
  const dir = mkdtempSync(join(tmpdir(), 'bt-store-'));
  dirs.push(dir);
  const c = new Cache(dir);
  const files: [string, string][] = [['AUSDT', '2023-01'], ['AUSDT', '2023-02'], ['AUSDT', '2023-03'], ['BUSDT', '2023-01']];
  files.forEach(([s, m], f) => {
    const start = Date.parse(`${m}-01T00:00:00Z`);
    const csv = Array.from({ length: 50 }, (_, i) => {
      const p = 100 * (f + 1) + i;
      return `${start + i * 60_000},${p},${p + 2},${p - 2},${p + 1},${i},0,${p * i},0,0,0,0`;
    }).join('\n');
    c.writeRaw(klineKey(s, '1m', m), zipSync({ 'x.csv': strToU8(csv) }));
    c.mark(klineKey(s, '1m', m), 'ok');
  });
  c.mark(klineKey('AUSDT', '1m', '2023-04'), 'missing');
  return c;
}

/** What the report did for every signal before the arrays were reused. */
function rebuilt(store: DataStore, s: string, months: string[]): { bars: KlineCols; loaded: number } {
  const parts: KlineCols[] = [];
  for (const m of months) {
    const k = store.m1(s, m);
    if (!k) break;
    parts.push(k);
  }
  return { bars: concatCols(parts), loaded: parts.length };
}

describe('m1Months', () => {
  it('gives the same bars as rebuilding them for every signal, in any order of coins and months', () => {
    const c = cache();
    const store = new DataStore(c);
    const reference = new DataStore(c);
    const asked: [string, string[]][] = [
      ['AUSDT', ['2023-01']],
      ['AUSDT', ['2023-01']],
      ['AUSDT', ['2023-01', '2023-02']],
      ['AUSDT', ['2023-02']],
      ['AUSDT', ['2023-02', '2023-03']],
      ['AUSDT', ['2023-03', '2023-04']], // the second month is missing
      ['AUSDT', ['2023-04']],
      ['AUSDT', ['2023-04', '2023-03']], // a hole first: nothing after it counts
      ['AUSDT', []],
      ['BUSDT', ['2023-01']],
      ['AUSDT', ['2023-01']], // back to an earlier coin
    ];
    for (const [s, months] of asked) expect(store.m1Months(s, months)).toEqual(rebuilt(reference, s, months));
  });

  it('builds the arrays once for signals in a row with the same coin and months', () => {
    const store = new DataStore(cache());
    const first = store.m1Months('AUSDT', ['2023-01', '2023-02']).bars;
    expect(first.openMs).toHaveLength(100);
    expect(store.m1Months('AUSDT', ['2023-01', '2023-02']).bars).toBe(first);
    expect(store.m1Months('AUSDT', ['2023-02']).bars).not.toBe(first);
  });
});
