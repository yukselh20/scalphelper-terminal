import { createHash } from 'node:crypto';
import type { Cache } from './cache';
import { DATA_HOST, type Fetcher } from './listing';

export interface DownloadDeps {
  fetch: Fetcher;
  cache: Cache;
  concurrency: number;
  log(msg: string): void;
  retries?: number;
  /** Backoff wait; tests pass a no-op. */
  sleep?: (ms: number) => Promise<void>;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Progress is logged every this many files. */
const LOG_EVERY = 200;
/** The manifest is saved at most this often (it is written whole, so per-file saves grow with its square). */
const SAVE_EVERY_MS = 30_000;

type One = 'ok' | 'missing' | 'failed';

/**
 * Downloads every key not already `ok` or `missing`: the zip and its `.CHECKSUM`, checked by
 * sha256 before anything is written. 404 → `missing`; 5xx, network errors and checksum mismatches
 * are retried with backoff, `retries` tries in all (default 3), then reported as failed.
 */
export async function downloadAll(keys: string[], deps: DownloadDeps): Promise<{ ok: number; missing: number; failed: string[] }> {
  const todo = keys.filter((k) => deps.cache.state(k) === undefined);
  const result = { ok: 0, missing: 0, failed: [] as string[] };
  let next = 0;
  let done = 0;
  let savedAt = Date.now();
  const worker = async () => {
    while (next < todo.length) {
      const key = todo[next++]!;
      const r = await one(key, deps);
      if (r === 'failed') result.failed.push(key);
      else result[r]++;
      if (++done % LOG_EVERY === 0) deps.log(`downloaded ${done} / ${todo.length}`);
      if (Date.now() - savedAt >= SAVE_EVERY_MS) {
        deps.cache.save();
        savedAt = Date.now();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(deps.concurrency, todo.length)) }, worker));
  deps.cache.save();
  return result;
}

async function one(key: string, deps: DownloadDeps): Promise<One> {
  const tries = deps.retries ?? 3;
  const sleep = deps.sleep ?? realSleep;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const zip = await deps.fetch(`${DATA_HOST}/${key}`);
      if (zip.status === 404) {
        deps.cache.mark(key, 'missing');
        return 'missing';
      }
      if (zip.status !== 200) throw new Error(`HTTP ${zip.status}`);
      const sum = await deps.fetch(`${DATA_HOST}/${key}.CHECKSUM`);
      const actual = createHash('sha256').update(zip.body).digest('hex');
      if (sum.status === 200) {
        const expected = new TextDecoder().decode(sum.body).trim().split(/\s+/)[0]?.toLowerCase();
        if (expected !== actual) throw new Error('checksum mismatch');
      } else if (sum.status !== 404) throw new Error(`CHECKSUM HTTP ${sum.status}`);
      else deps.log(`no CHECKSUM for ${key}; kept unverified`);
      deps.cache.writeRaw(key, zip.body);
      deps.cache.mark(key, 'ok', actual);
      return 'ok';
    } catch (err) {
      deps.log(`${key}: ${(err as Error).message} (try ${attempt} of ${tries})`);
      if (attempt < tries) await sleep(1000 * 2 ** (attempt - 1));
    }
  }
  return 'failed';
}

/** The data type of a bucket key: `klines/<interval>` for klines, else the folder (`metrics`, `fundingRate`). */
export function dataType(key: string): string {
  const parts = key.split('/');
  const i = parts.findIndex((p) => p === 'monthly' || p === 'daily');
  const type = parts[i + 1] ?? '';
  return type === 'klines' ? `klines/${parts[i + 3]}` : type;
}

export function estimate(keys: string[], perFileBytes: Record<string, number>): { files: number; bytes: number } {
  return { files: keys.length, bytes: keys.reduce((sum, k) => sum + (perFileBytes[dataType(k)] ?? 0), 0) };
}
