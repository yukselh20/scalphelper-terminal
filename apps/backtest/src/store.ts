import { readFileSync } from 'node:fs';
import type { Cache } from './cache';
import type { HistoryLoaders } from './history';
import { fundingKey, klineKey, metricsKey } from './keys';
import { parseFunding, parseKlines, parseMetrics, type FundingRow, type KlineCols, type MetricsCols } from './parse';
import { unzipSingle } from './zip';

/** Parsed files from the download cache; a key not downloaded (or missing from the bucket) reads as null. */
export class DataStore implements HistoryLoaders {
  private readonly memo = new Map<string, unknown>();
  private lastM1: { key: string; bars: KlineCols; loaded: number } | null = null;

  constructor(
    private readonly cache: Cache,
    private readonly memoSize = 64,
  ) {}

  private read<T>(key: string, parse: (csv: string) => T): T | null {
    if (this.memo.has(key)) return this.memo.get(key) as T | null;
    const value = this.cache.state(key) === 'ok' ? parse(unzipSingle(readFileSync(this.cache.rawPath(key)))) : null;
    this.memo.set(key, value);
    if (this.memo.size > this.memoSize) this.memo.delete(this.memo.keys().next().value!);
    return value;
  }

  m15 = (s: string, month: string): KlineCols | null => this.read(klineKey(s, '15m', month), parseKlines);
  m1 = (s: string, month: string): KlineCols | null => this.read(klineKey(s, '1m', month), parseKlines);
  klines = (s: string, tf: '1h' | '4h', month: string): KlineCols | null => this.read(klineKey(s, tf, month), parseKlines);
  metrics = (s: string, day: string): MetricsCols | null => this.read(metricsKey(s, day), parseMetrics);
  funding = (s: string, month: string): FundingRow[] => this.read(fundingKey(s, month), parseFunding) ?? [];

  /**
   * The 1m bars of `months` as one series, up to the first month missing; `loaded` = how many that
   * is. The last answer is kept, so signals taken coin by coin in time order share one set of
   * arrays: a copy per signal (2.5 MB a month) kept the garbage collector busy for hours. Read only.
   */
  m1Months(s: string, months: string[]): { bars: KlineCols; loaded: number } {
    const key = `${s} ${months.join(' ')}`;
    if (this.lastM1?.key !== key) {
      const parts: KlineCols[] = [];
      for (const m of months) {
        const k = this.m1(s, m);
        if (!k) break;
        parts.push(k);
      }
      this.lastM1 = { key, bars: concatCols(parts), loaded: parts.length };
    }
    const { bars, loaded } = this.lastM1;
    return { bars, loaded };
  }
}

/** Several months of bars as one series. */
export function concatCols(parts: (KlineCols | null)[]): KlineCols {
  const list = parts.filter((p): p is KlineCols => p !== null);
  const join = (k: keyof KlineCols) => {
    const out = new Float64Array(list.reduce((n, p) => n + p[k].length, 0));
    let at = 0;
    for (const p of list) {
      out.set(p[k], at);
      at += p[k].length;
    }
    return out;
  };
  return { openMs: join('openMs'), o: join('o'), h: join('h'), l: join('l'), c: join('c'), v: join('v'), qv: join('qv') };
}
