import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { Cache } from './cache';
import { fundingKey, klineKey } from './keys';
import type { SimResult } from './trend';
import { AXIS, FROM_DAY, HALF_DAY, loadCoin, renderTrend, summarise, TO_DAY } from './trendRun';

const BAR = 900_000;
const day = (d: number) => new Date(AXIS.startMs + d * 86_400_000).toISOString().slice(0, 10);

describe('the registered dates', () => {
  it('run from 2022-01-01 to 2026-10-31, split after 2024-05-31', () => {
    expect([FROM_DAY, HALF_DAY, TO_DAY, AXIS.days].map(day)).toEqual(['2022-01-01', '2024-05-31', '2026-10-31', '2026-11-01']);
  });
});

describe('loadCoin', () => {
  const zip = (csv: string) => zipSync({ 'a.csv': strToU8(csv) });
  const cacheWith = (files: Record<string, string>, missing: string[] = []) => {
    const cache = new Cache(mkdtempSync(join(tmpdir(), 'trend-')));
    for (const [k, csv] of Object.entries(files)) {
      cache.writeRaw(k, zip(csv));
      cache.mark(k, 'ok');
    }
    for (const k of missing) cache.mark(k, 'missing');
    return cache;
  };
  const start = Date.UTC(2024, 0, 1);
  const klines = Array.from({ length: 31 * 96 }, (_, i) => [start + i * BAR, 100, 101, 99, 100, 1, 0, 50].join(',')).join('\n');
  const coin = { binance: 'XUSDT', firstMonth: '2024-01', lastMonth: '2024-01' };
  const kKey = klineKey('XUSDT', '15m', '2024-01');
  const fKey = fundingKey('XUSDT', '2024-01');

  it('reads the cached klines and funding of the coin', () => {
    const [s] = loadCoin(cacheWith({ [kKey]: klines, [fKey]: `calc_time,funding_interval_hours,last_funding_rate\n${start + 8 * 3_600_000 + 7},8,0.0003` }), coin, undefined);
    const d = Math.round((start - AXIS.startMs) / 86_400_000);
    expect(s!.fund[d]).toBeCloseTo(0.03, 12);
    expect(s!.qv[d]).toBe(4800);
    expect(s!.fundMissing[d]).toBe(0);
  });

  it('flags a funding file the bucket does not have', () => {
    const [s] = loadCoin(cacheWith({ [kKey]: klines }, [fKey]), coin, undefined);
    expect(s!.fundMissing[Math.round((start - AXIS.startMs) / 86_400_000)]).toBe(1);
  });

  it('stops on a file that was never downloaded instead of treating it as empty', () => {
    expect(() => loadCoin(cacheWith({ [kKey]: klines }), coin, undefined)).toThrow(/fundingRate/);
    expect(() => loadCoin(cacheWith({}, [fKey]), coin, undefined)).toThrow(/15m/);
  });
});

describe('summarise and renderTrend', () => {
  const result = (f: (i: number) => number): SimResult => ({
    days: Array.from({ length: TO_DAY - FROM_DAY + 1 }, (_, i) => ({ day: FROM_DAY + i, ret: f(i), gross: 0.1, turnover: 0.01, held: ['A'] })),
    contributions: new Map([['A', 0.5], ['B', 0.5]]),
    costs: 0.01,
    funding: 0.02,
    trades: 5,
    coinDays: 100,
    fundingMissingDays: 3,
  });
  const base = result((i) => 0.001 * Math.sin(i));
  const strat = result((i) => 0.0005 * Math.sin(i) + 0.0004 + 0.0002 * Math.cos(i * 1.7));

  it('splits the halves after 2024-05-31', () => {
    const s = summarise(result((i) => (i <= HALF_DAY - FROM_DAY ? 0.001 : -0.001)), base);
    expect(s.firstHalf).toBeGreaterThan(0);
    expect(s.secondHalf).toBeLessThan(0);
    expect(s.firstHalf).toBeCloseTo(1.001 ** (HALF_DAY - FROM_DAY + 1) - 1, 10);
  });

  it('says passed or not proven, from the primary version only', () => {
    expect(renderTrend({ long: strat, always: base, longShort: base }, 'abc')).toContain('**Passed**');
    expect(renderTrend({ long: base, always: strat, longShort: strat }, 'abc')).toContain('**Not proven**');
  });
});
