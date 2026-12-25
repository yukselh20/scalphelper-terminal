import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Cache } from './cache';
import { downloadAll, estimate } from './download';
import type { Fetcher } from './listing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tempCache = () => {
  const dir = mkdtempSync(join(tmpdir(), 'bt-cache-'));
  dirs.push(dir);
  return new Cache(dir);
};
const bytes = (s: string) => new TextEncoder().encode(s);
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const KEY = 'data/futures/um/monthly/klines/BTCUSDT/15m/BTCUSDT-15m-2025-01.zip';
const BODY = bytes('zip-bytes');

/** A fake bucket: `files` by key; a CHECKSUM is served for each unless `badSum` names it. */
function bucket(files: Record<string, Uint8Array>, opts: { badSum?: Set<string>; failFirst?: Map<string, number> } = {}) {
  const calls: string[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetch: Fetcher = async (url) => {
    calls.push(url);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    inFlight--;
    const key = url.replace('https://data.binance.vision/', '');
    const fails = opts.failFirst?.get(key) ?? 0;
    if (fails > 0) {
      opts.failFirst!.set(key, fails - 1);
      return { status: 503, body: new Uint8Array() };
    }
    if (key.endsWith('.CHECKSUM')) {
      const zipKey = key.slice(0, -'.CHECKSUM'.length);
      const body = files[zipKey];
      if (!body) return { status: 404, body: new Uint8Array() };
      const sum = opts.badSum?.has(zipKey) ? '0'.repeat(64) : sha(body);
      return { status: 200, body: bytes(`${sum}  ${zipKey.split('/').pop()}\n`) };
    }
    const body = files[key];
    return body ? { status: 200, body } : { status: 404, body: new Uint8Array() };
  };
  return { fetch, calls, max: () => maxInFlight };
}
const deps = (cache: Cache, fetch: Fetcher, concurrency = 4) => ({ fetch, cache, concurrency, log: () => {}, sleep: async () => {} });

describe('downloadAll', () => {
  it('writes a verified file and marks it ok; a second run fetches nothing', async () => {
    const cache = tempCache();
    const b = bucket({ [KEY]: BODY });
    expect(await downloadAll([KEY], deps(cache, b.fetch))).toEqual({ ok: 1, missing: 0, failed: [] });
    expect(readFileSync(cache.rawPath(KEY))).toEqual(Buffer.from(BODY));
    expect(cache.state(KEY)).toBe('ok');
    const again = bucket({ [KEY]: BODY });
    await downloadAll([KEY], deps(new Cache(cache.root), again.fetch));
    expect(again.calls).toEqual([]);
  });

  it('a 404 is marked missing and not asked for again', async () => {
    const cache = tempCache();
    expect(await downloadAll([KEY], deps(cache, bucket({}).fetch))).toEqual({ ok: 0, missing: 1, failed: [] });
    const again = bucket({});
    await downloadAll([KEY], deps(new Cache(cache.root), again.fetch));
    expect(again.calls).toEqual([]);
  });

  it('a checksum mismatch is never written and ends failed after 3 tries', async () => {
    const cache = tempCache();
    const b = bucket({ [KEY]: BODY }, { badSum: new Set([KEY]) });
    const r = await downloadAll([KEY], deps(cache, b.fetch));
    expect(r.failed).toEqual([KEY]);
    expect(existsSync(cache.rawPath(KEY))).toBe(false);
    expect(b.calls.filter((u) => u.endsWith('.zip'))).toHaveLength(3);
  });

  it('a 503 then a 200 ends ok', async () => {
    const cache = tempCache();
    const b = bucket({ [KEY]: BODY }, { failFirst: new Map([[KEY, 1]]) });
    expect((await downloadAll([KEY], deps(cache, b.fetch))).ok).toBe(1);
  });

  it('a file marked ok but gone from disk (half-written, deleted) is fetched again', async () => {
    const cache = tempCache();
    await downloadAll([KEY], deps(cache, bucket({ [KEY]: BODY }).fetch));
    unlinkSync(cache.rawPath(KEY));
    const again = bucket({ [KEY]: BODY });
    await downloadAll([KEY], deps(new Cache(cache.root), again.fetch));
    expect(again.calls.length).toBeGreaterThan(0);
    expect(existsSync(cache.rawPath(KEY))).toBe(true);
  });

  it('keeps at most `concurrency` fetches in flight', async () => {
    const files = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`k/${i}.zip`, bytes(`f${i}`)]));
    const b = bucket(files);
    await downloadAll(Object.keys(files), deps(tempCache(), b.fetch, 2));
    expect(b.max()).toBeLessThanOrEqual(2);
  });
});

describe('estimate', () => {
  it('sums per data type', () => {
    const keys = [KEY, KEY.replace('2025-01', '2025-02'), 'data/futures/um/daily/metrics/BTCUSDT/BTCUSDT-metrics-2025-01-01.zip'];
    expect(estimate(keys, { 'klines/15m': 100, metrics: 10 })).toEqual({ files: 3, bytes: 210 });
  });
});
