import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CgUsage } from './coingecko';

export interface CoinGeckoFile {
  /** The monthly call count as saved; this month at 0 without a usable file. */
  readonly usage: CgUsage;
  /** The whole file as last saved (the fundamentals table), or null. */
  readonly saved: unknown;
  saveUsage(usage: CgUsage): void;
  saveTable(table: unknown): void;
}

/**
 * `<dir>/coingecko.json`: the monthly CoinGecko call count and the fundamentals table in one file,
 * so a restart costs no call. Written whole to a temporary file and renamed over the old one.
 */
export function openCoinGeckoFile(dir: string, deps: { log: (m: string) => void; now?: () => number }): CoinGeckoFile {
  const path = join(dir, 'coingecko.json');
  const thisMonth = () => new Date((deps.now ?? Date.now)()).toISOString().slice(0, 7);
  let saved: unknown = null;
  try {
    saved = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') deps.log(`Could not read ${path}; the CoinGecko call count starts at 0.`);
  }
  const s = saved as { usage?: CgUsage } | null;
  let usage: CgUsage =
    s && typeof s === 'object' && typeof s.usage?.month === 'string' && Number.isFinite(s.usage.used) ? s.usage : { month: thisMonth(), used: 0 };
  let table: unknown = saved;

  const write = () => {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${path}.tmp`, JSON.stringify({ ...(table as object), usage }));
      renameSync(`${path}.tmp`, path);
    } catch (err) {
      deps.log(`Could not write ${path}: ${(err as Error).message}`);
    }
  };

  return {
    get usage() {
      return usage;
    },
    saved,
    saveUsage(next) {
      usage = next;
      write();
    },
    saveTable(next) {
      table = next;
      write();
    },
  };
}
