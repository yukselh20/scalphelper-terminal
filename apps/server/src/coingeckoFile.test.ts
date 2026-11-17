import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openCoinGeckoFile } from './coingeckoFile';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = Date.UTC(2026, 10, 17, 12);

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-cg-'));
  dirs.push(dir);
  const logs: string[] = [];
  const open = () => openCoinGeckoFile(dir, { log: (m) => logs.push(m), now: () => NOW });
  return { dir, logs, open, file: join(dir, 'coingecko.json') };
}

describe('CoinGecko file', () => {
  it('starts this month at 0 with no table when there is no file, and writes nothing', () => {
    const { dir, logs, open } = setup();
    const cg = open();
    expect(cg.usage).toEqual({ month: '2026-11', used: 0 });
    expect(cg.saved).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('keeps the call count across a restart', () => {
    const { open } = setup();
    open().saveUsage({ month: '2026-11', used: 42 });
    expect(open().usage).toEqual({ month: '2026-11', used: 42 });
  });

  it('keeps the table when the count is saved, and the count when the table is saved', () => {
    const { open } = setup();
    const first = open();
    first.saveTable({ records: ['btc'] });
    first.saveUsage({ month: '2026-11', used: 3 });
    first.saveTable({ records: ['btc', 'eth'] });
    const again = open();
    expect(again.usage).toEqual({ month: '2026-11', used: 3 });
    expect(again.saved).toMatchObject({ records: ['btc', 'eth'] });
  });

  it('leaves no temporary file behind', () => {
    const { dir, open } = setup();
    open().saveUsage({ month: '2026-11', used: 1 });
    expect(readdirSync(dir)).toEqual(['coingecko.json']);
  });

  it('says so when the file cannot be read, then starts at 0', () => {
    const { file, logs, open } = setup();
    writeFileSync(file, '{"usage": {"month": "2026-11", "us');
    const cg = open();
    expect(cg.usage).toEqual({ month: '2026-11', used: 0 });
    expect(cg.saved).toBeNull();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('coingecko.json');
    expect(logs[0]).toContain('count starts at 0');
  });

  it('starts at 0 when the saved count is not a number', () => {
    const { file, open } = setup();
    writeFileSync(file, JSON.stringify({ usage: { month: '2026-11', used: 'x' } }));
    expect(open().usage).toEqual({ month: '2026-11', used: 0 });
    expect(existsSync(file)).toBe(true);
  });
});
