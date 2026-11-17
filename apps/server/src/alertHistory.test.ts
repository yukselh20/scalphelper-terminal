import type { AlertEntry } from '@scalphelper/shared';
import * as realFs from 'node:fs';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertHistory } from './alertHistory';
import { AlertStore } from './alertStore';

const NOW = Date.UTC(2026, 10, 17, 9, 0, 0);
const DAY = 86_400_000;
const FILE = 'alert-history.jsonl';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function setup(fs?: ConstructorParameters<typeof AlertHistory>[0]['fs']) {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-history-'));
  dirs.push(dir);
  const logs: string[] = [];
  let last = 0;
  const counter = { lastSeq: () => last, setLastSeq: (seq: number) => (last = seq) };
  const make = () => new AlertHistory({ dir, log: (m) => logs.push(m), counter, now: () => Date.now(), ...(fs ? { fs } : {}) });
  const lines = () => readFileSync(join(dir, FILE), 'utf8').split('\n').filter((l) => l !== '');
  return { dir, logs, make, lines };
}

const entry = (patch: Partial<AlertEntry> = {}): Omit<AlertEntry, 'seq'> => ({
  t: Date.now(),
  ruleId: 'r1',
  ruleName: 'Price',
  kind: 'price',
  symbol: 'HUMAUSDT_PERP',
  title: 'HUMAUSDT 0.01023 crossed 0.01020 ↑',
  silent: false,
  delivered: true,
  ...patch,
});

describe('AlertHistory', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('appends one line per entry; seq keeps increasing across a reload', () => {
    const { make, lines } = setup();
    const history = make();
    history.load();
    expect(history.append(entry()).seq).toBe(1);
    expect(history.append(entry({ symbol: 'BTCUSDT_PERP' })).seq).toBe(2);
    expect(lines()).toHaveLength(2);
    expect(JSON.parse(lines()[1]!)).toMatchObject({ seq: 2, symbol: 'BTCUSDT_PERP' });
    const again = make();
    again.load();
    expect(again.page().map((e) => e.seq)).toEqual([2, 1]);
    expect(again.append(entry()).seq).toBe(3);
  });

  it('seq comes from the counter in alerts.json: a lost or emptied history file never reuses numbers; missed shows new entries', () => {
    const { dir } = setup();
    const storeOf = () => {
      const s = new AlertStore({ dir, log: () => {}, newId: () => 'x', now: () => Date.now() });
      s.load();
      return s;
    };
    const store = storeOf();
    const history = new AlertHistory({ dir, log: () => {}, now: () => Date.now(), counter: store });
    history.load();
    history.append(entry());
    history.append(entry());
    expect(history.append(entry()).seq).toBe(3);
    store.ack(3);
    rmSync(join(dir, FILE)); // lost, or trimmed empty after 30 quiet days
    const store2 = storeOf();
    const again = new AlertHistory({ dir, log: () => {}, now: () => Date.now(), counter: store2 });
    again.load();
    expect(again.append(entry({ delivered: false })).seq).toBe(4);
    expect(again.missed(store2.ackSeq()).map((e) => e.seq)).toEqual([4]);
  });

  it('skips a truncated last line, logs once, and the next seq is larger than every good one', () => {
    const { dir, make, logs, lines } = setup();
    const good = (seq: number) => JSON.stringify({ ...entry(), seq });
    writeFileSync(join(dir, FILE), `${good(1)}\n${good(7)}\nnot json\n{"seq":9,"t":`);
    const history = make();
    history.load();
    expect(history.page().map((e) => e.seq)).toEqual([7, 1]);
    expect(logs).toEqual(['alert-history.jsonl: 2 unreadable lines skipped']);
    expect(history.append(entry()).seq).toBe(8);
    // The broken tail is gone, so the new line is whole and reloads.
    const again = make();
    again.load();
    expect(again.page().map((e) => e.seq)).toEqual([8, 7, 1]);
    expect(lines()).toHaveLength(3);
  });

  it('trim keeps the newest 2,000 entries', () => {
    const { dir, make, lines } = setup();
    // Written at once: 2,001 separate appends can take seconds on Windows.
    writeFileSync(join(dir, FILE), Array.from({ length: 2001 }, (_, i) => `${JSON.stringify({ ...entry(), seq: i + 1 })}\n`).join(''));
    const history = make();
    history.load();
    history.trim();
    expect(lines()).toHaveLength(2000);
    expect(JSON.parse(lines()[0]!).seq).toBe(2);
    expect(history.page(undefined, 1)[0]!.seq).toBe(2001);
    const again = make();
    again.load();
    expect(again.append(entry()).seq).toBe(2002);
  });

  it('trim drops entries older than 30 days', () => {
    const { make, lines } = setup();
    const history = make();
    history.load();
    history.append(entry({ t: NOW - 31 * DAY }));
    history.append(entry({ t: NOW - 29 * DAY }));
    history.trim();
    expect(history.page().map((e) => e.seq)).toEqual([2]);
    expect(lines()).toHaveLength(1);
  });

  it('start trims at once and then every hour', () => {
    const { make } = setup();
    const history = make();
    history.load();
    history.append(entry({ t: NOW - 31 * DAY }));
    history.append(entry({ t: NOW - 30 * DAY + 30 * 60_000 }));
    history.start();
    expect(history.page().map((e) => e.seq)).toEqual([2]);
    vi.advanceTimersByTime(3_600_000);
    expect(history.page()).toEqual([]);
    history.stop();
  });

  it('pages newest first, 100 at a time, before a seq', () => {
    const { make } = setup();
    const history = make();
    history.load();
    for (let i = 0; i < 250; i++) history.append(entry());
    const first = history.page();
    expect(first).toHaveLength(100);
    expect([first[0]!.seq, first.at(-1)!.seq]).toEqual([250, 151]);
    const second = history.page(151);
    expect([second[0]!.seq, second.at(-1)!.seq]).toEqual([150, 51]);
    expect(history.page(51).map((e) => e.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 50 - i));
    expect(history.page(1)).toEqual([]);
    expect(history.page(undefined, 3).map((e) => e.seq)).toEqual([250, 249, 248]);
  });

  it('missed: not delivered, not silent and after ackSeq, oldest first', () => {
    const { make } = setup();
    const history = make();
    history.load();
    history.append(entry({ delivered: false })); // 1: acknowledged below
    history.append(entry({ delivered: true })); // 2
    history.append(entry({ delivered: false, silent: true })); // 3
    history.append(entry({ delivered: false })); // 4
    history.append(entry({ delivered: false })); // 5
    expect(history.missed(1).map((e) => e.seq)).toEqual([4, 5]);
    expect(history.missed(5)).toEqual([]);
  });

  it('a failed append is logged, the entry still returned, and the error held until an append succeeds', () => {
    let fail = true;
    const fs = {
      ...realFs,
      appendFileSync: ((...args: Parameters<typeof appendFileSync>) => {
        if (fail) throw new Error('EACCES: permission denied');
        appendFileSync(...args);
      }) as typeof appendFileSync,
    };
    const { make, logs } = setup(fs);
    const history = make();
    history.load();
    const first = history.append(entry());
    expect(first.seq).toBe(1);
    expect(logs).toEqual(['Alerts: history could not be saved: EACCES: permission denied']);
    expect(history.writeError()).toBe('alert history could not be saved: EACCES: permission denied');
    fail = false;
    expect(history.append(entry()).seq).toBe(2);
    expect(history.writeError()).toBeNull();
  });
});
