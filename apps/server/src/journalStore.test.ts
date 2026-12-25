import type { FastContext, Trade, TradeContext } from '@scalphelper/shared';
import * as realFs from 'node:fs';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JournalStore, type JournalEvent, type JournalFs } from './journalStore';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-journal-'));
  dirs.push(dir);
  let id = 0;
  const make = (fs?: JournalFs) => {
    const store = new JournalStore({ dir, log: () => {}, newId: () => `e${++id}`, ...(fs ? { fs } : {}) });
    store.load();
    return store;
  };
  const main = join(dir, 'journal.jsonl');
  const backup = join(dir, 'journal.bak.jsonl');
  return { dir, make, main, backup, lines: (path: string) => readFileSync(path, 'utf8').split('\n').filter((l) => l !== '') };
}

const FAST: FastContext = { fundingPct: null, fundingHours: 8, oiChgPct: null, oiWindowMin: 15, chgPct: null, volUsd: null, volRank: null, btcChgPct: null, book: null };
const trade = (id: string, t = 1000): Trade => ({ id, symbol: 'AUSDT_PERP', side: 'long', mode: 'paper', stop: 98, target: null, tags: ['OI'], note: '', confidence: 2, t, entry: 100, btcEntry: 50_000, stopPct: 2 });
const open = (id: string, t?: number) => ({ type: 'open' as const, trade: trade(id, t), fast: FAST });
const MINUTE = { hi: 101, lo: 99, touch: null, partial: false, close: 100 };

describe('JournalStore', () => {
  it('a restart gives the same trades, newest first, and both copies hold every line', () => {
    const { make, main, backup } = setup();
    const store = make();
    const revs: number[] = [];
    store.onChange((rev) => revs.push(rev));
    store.append(open('trade-1', 1000));
    store.append(open('trade-2', 2000));
    store.append({ type: 'entryMinute', tradeId: 'trade-1', minute: MINUTE });
    store.append({ type: 'closeAsk', tradeId: 'trade-1', ask: { t: 5, price: 101, btc: 1 } });
    store.append({ type: 'exit', tradeId: 'trade-1', exit: { kind: 'manual', t: 5, price: 101, bestPct: 1, worstPct: 0, partial: false } });
    store.append({ type: 'result', tradeId: 'trade-1', result: { netPct: 0.86, r: 0.43, fundingPct: 0, btcPct: 0 } });
    store.append({ type: 'horizon', tradeId: 'trade-1', horizon: '1h', result: { price: 1, fundingPct: 0, netPct: 2 } });
    store.append({ type: 'voidAsk', tradeId: 'trade-2', ask: { t: 9, reason: 'wrong coin' } });
    store.append({ type: 'void', tradeId: 'trade-2' });
    expect(store.trades().map((t) => t.id)).toEqual(['trade-2', 'trade-1']);
    expect(revs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(readFileSync(main, 'utf8')).toBe(readFileSync(backup, 'utf8'));
    const again = make();
    expect(again.all()).toEqual(store.all());
    expect(again.notices()).toEqual([]);
  });

  it('what is saved cannot be changed by a later event', () => {
    const { make } = setup();
    const store = make();
    store.append(open('trade-1'));
    store.append({ type: 'open', trade: { ...trade('trade-1'), entry: 1 }, fast: FAST });
    const exit = { kind: 'stop' as const, t: 5, price: 98, bestPct: 0, worstPct: -2, partial: false };
    store.append({ type: 'exit', tradeId: 'trade-1', exit });
    store.append({ type: 'exit', tradeId: 'trade-1', exit: { ...exit, kind: 'target', price: 120 } });
    expect(store.get('trade-1')!.view).toMatchObject({ entry: 100, exit: { kind: 'stop', price: 98 } });
  });

  it('every kind of event: the first one counts, also after a restart', () => {
    const { make } = setup();
    const store = make();
    const tradeId = 'trade-1';
    store.append(open(tradeId));
    const context = (sealedAt: number) => ({ ...FAST, sealedAt }) as unknown as TradeContext;
    const twice: [JournalEvent, JournalEvent][] = [
      [{ type: 'context', tradeId, context: context(1) }, { type: 'context', tradeId, context: context(2) }],
      [{ type: 'touch', tradeId, touch: { kind: 'stop', t: 1 } }, { type: 'touch', tradeId, touch: { kind: 'target', t: 2 } }],
      [{ type: 'entryMinute', tradeId, minute: MINUTE }, { type: 'entryMinute', tradeId, minute: { ...MINUTE, hi: 1 } }],
      [{ type: 'horizon', tradeId, horizon: '1h', result: { price: 1, fundingPct: 0, netPct: 1 } }, { type: 'horizon', tradeId, horizon: '1h', result: { price: 2, fundingPct: 0, netPct: 2 } }],
      [{ type: 'closeAsk', tradeId, ask: { t: 1, price: 101, btc: 1 } }, { type: 'closeAsk', tradeId, ask: { t: 2, price: 120, btc: 2 } }],
      [{ type: 'result', tradeId, result: { netPct: 1, r: 1, fundingPct: 0, btcPct: 0 } }, { type: 'result', tradeId, result: { netPct: 9, r: 9, fundingPct: 0, btcPct: 0 } }],
    ];
    for (const [first, second] of twice) {
      store.append(first);
      store.append(second);
    }
    store.append(open('trade-2'));
    store.append({ type: 'voidAsk', tradeId: 'trade-2', ask: { t: 1, reason: 'a' } });
    store.append({ type: 'voidAsk', tradeId: 'trade-2', ask: { t: 2, reason: 'b' } });
    store.append({ type: 'void', tradeId: 'trade-2' });
    for (const s of [store, make()]) {
      expect(s.get(tradeId)).toMatchObject({
        touch: { kind: 'stop' },
        entryMinute: MINUTE,
        closeAsk: { t: 1, price: 101 },
        view: { context: { sealedAt: 1 }, closeAskedAt: 1, horizons: { '1h': { price: 1 } }, result: { netPct: 1 } },
      });
      expect(s.get('trade-2')!.view).toMatchObject({ voidAskedAt: 1, void: { t: 1, reason: 'a' } });
    }
  });

  it('a line damaged in one copy is taken from the other, and the copies are repaired', () => {
    const { make, main, backup, lines } = setup();
    const store = make();
    for (const id of ['trade-1', 'trade-2', 'trade-3']) store.append(open(id));
    const good = readFileSync(main, 'utf8');
    const [a, b, c] = lines(main);
    writeFileSync(main, `${a}\n${b!.slice(0, 40)}\n${c}\n`);
    writeFileSync(backup, `${a!.slice(3)}\n${b}\n${c}\n`);
    const again = make();
    expect(again.trades()).toHaveLength(3);
    expect(again.notices()).toEqual([]);
    expect(readFileSync(main, 'utf8')).toBe(good);
    expect(readFileSync(backup, 'utf8')).toBe(good);
  });

  it('a deleted main file comes back whole from the backup', () => {
    const { make, main } = setup();
    make().append(open('trade-1'));
    rmSync(main);
    expect(make().trades()).toHaveLength(1);
    expect(existsSync(main)).toBe(true);
  });

  it('a line damaged in both copies is set aside and named', () => {
    const { dir, make, main, backup, lines } = setup();
    const store = make();
    store.append(open('trade-1'));
    store.append(open('trade-2'));
    for (const path of [main, backup]) writeFileSync(path, `${lines(path)[0]}\n{"id":"e2","n":2,"ty`);
    const again = make();
    expect(again.trades()).toHaveLength(1);
    expect(again.notices()).toEqual([expect.stringContaining('1 journal line could not be read in either copy')]);
    expect(readFileSync(join(dir, 'journal.bad.jsonl'), 'utf8')).toContain('"n":2');
    again.append(open('trade-3'));
    expect(make().trades().map((t) => t.id).sort()).toEqual(['trade-1', 'trade-3']);
  });

  it('copies that disagree on a line: shown from the main file, both kept, and named', () => {
    const { make, main, backup } = setup();
    make().append(open('trade-1'));
    writeFileSync(main, readFileSync(main, 'utf8').replace('"entry":100', '"entry":90'));
    const before = readFileSync(backup, 'utf8');
    const again = make();
    expect(again.notices()).toEqual([expect.stringContaining('changed outside the app')]);
    expect(again.trades()[0]!.entry).toBe(90);
    expect(readFileSync(backup, 'utf8')).toBe(before);
  });

  it('a failed save is refused, changes nothing, and does not spoil the next line', () => {
    const { make, main } = setup();
    let fail = false;
    const fs: JournalFs = {
      ...realFs,
      writeFileSync: ((fd: number, data: string) => {
        if (!fail) return realFs.writeFileSync(fd, data);
        realFs.writeFileSync(fd, data.slice(0, 20));
        throw new Error('ENOSPC: disk full');
      }) as JournalFs['writeFileSync'],
    };
    const store = make(fs);
    store.append(open('trade-1'));
    fail = true;
    expect(() => store.append(open('trade-2'))).toThrow(/could not be saved: ENOSPC/);
    expect(store.trades()).toHaveLength(1);
    expect(store.rev()).toBe(1);
    fail = false;
    store.append(open('trade-3'));
    // The half line is gone too.
    expect(readFileSync(main, 'utf8').split('\n')).toHaveLength(3);
    expect(make().trades().map((t) => t.id).sort()).toEqual(['trade-1', 'trade-3']);
  });

  it('a save refused because the flush failed is gone from the file, also after a restart', () => {
    const { make, main } = setup();
    let fail = false;
    const fs: JournalFs = {
      ...realFs,
      fsyncSync: (fd: number) => {
        if (!fail) return realFs.fsyncSync(fd);
        fail = false;
        throw new Error('EIO');
      },
    };
    const store = make(fs);
    store.append(open('trade-1'));
    const before = readFileSync(main, 'utf8');
    fail = true;
    expect(() => store.append(open('trade-2'))).toThrow(/could not be saved: EIO/);
    expect(readFileSync(main, 'utf8')).toBe(before);
    expect(make().trades().map((t) => t.id)).toEqual(['trade-1']);
  });

  it('a refused line that cannot be taken back stops the journal and says so', () => {
    const { make } = setup();
    const fs: JournalFs = {
      ...realFs,
      fsyncSync: () => {
        throw new Error('EIO');
      },
      truncateSync: () => {
        throw new Error('EBUSY');
      },
    };
    const store = make(fs);
    expect(() => store.append(open('trade-1'))).toThrow();
    expect(store.notices()).toEqual([expect.stringContaining('may still be in journal.jsonl')]);
    expect(() => store.append(open('trade-2'))).toThrow(/may still be/);
  });

  it('a failed backup write keeps the trade and gives a notice; the next start fills the gap', () => {
    const { make, main, backup } = setup();
    const fs: JournalFs = {
      ...realFs,
      openSync: ((path: string, flags: string) => {
        if (String(path).endsWith('journal.bak.jsonl')) throw new Error('EBUSY');
        return realFs.openSync(path, flags);
      }) as JournalFs['openSync'],
    };
    const store = make(fs);
    store.append(open('trade-1'));
    expect(store.notices()).toEqual([expect.stringContaining('backup copy could not be written: EBUSY')]);
    make();
    expect(readFileSync(backup, 'utf8')).toBe(readFileSync(main, 'utf8'));
  });

  it('lines that are in one copy only are named: added by hand, or lost from the other', () => {
    for (const from of ['main', 'backup'] as const) {
      const files = setup();
      const store = files.make();
      store.append(open('trade-1'));
      store.append(open('trade-2'));
      const path = files[from];
      writeFileSync(path, `${files.lines(path)[0]}\n`);
      const again = files.make();
      expect(again.trades()).toHaveLength(2);
      expect(again.notices()).toEqual([expect.stringMatching(from === 'main' ? /1 journal line was only in journal.bak.jsonl/ : /1 journal line was only in journal.jsonl/)]);
    }
  });

  it('lines removed from both copies leave a hole in the numbers, which is named', () => {
    const { make, main, backup, lines } = setup();
    const store = make();
    for (const id of ['trade-1', 'trade-2', 'trade-3', 'trade-4']) store.append(open(id));
    for (const path of [main, backup]) writeFileSync(path, lines(path).filter((l) => !/trade-[13]/.test(l)).map((l) => `${l}\n`).join(''));
    expect(make().notices()).toEqual([expect.stringContaining('2 journal lines are missing from both copies')]);
  });

  it('a moved stop is a line of its own; the trade line never changes, and a restart gives the same', () => {
    const { make, main, lines } = setup();
    const store = make();
    store.append(open('trade-1'));
    const [first] = lines(main);
    store.append({ type: 'stopMove', tradeId: 'trade-1', move: { t: 2000, from: 98, to: 99 } });
    store.append({ type: 'stopMove', tradeId: 'trade-1', move: { t: 3000, from: 99, to: 101 } });
    expect(lines(main)).toHaveLength(3);
    expect(lines(main)[0]).toBe(first);
    expect(JSON.parse(lines(main)[2]!)).toEqual({ id: 'e3', n: 3, type: 'stopMove', tradeId: 'trade-1', move: { t: 3000, from: 99, to: 101 } });
    for (const s of [store, make()]) expect(s.trades()[0]).toMatchObject({ stop: 98, stopPct: 2, stopMoves: [{ t: 2000, from: 98, to: 99 }, { t: 3000, from: 99, to: 101 }] });
  });

  it('a stop line that breaks the rules does not count: wider, no price, another old stop, before the last, or after an end', () => {
    const { make } = setup();
    const store = make();
    const move = (tradeId: string, t: number, from: number, to: number) => store.append({ type: 'stopMove', tradeId, move: { t, from, to } });
    store.append(open('trade-1'));
    move('trade-1', 2000, 98, 97);
    move('trade-1', 2000, 98, null as unknown as number);
    move('trade-1', 2000, 98, 'x' as unknown as number);
    move('trade-1', 2000, 96, 99);
    move('trade-1', 500, 98, 99);
    move('trade-1', null as unknown as number, 98, 99);
    store.append({ type: 'stopMove', tradeId: 'trade-1' } as unknown as JournalEvent);
    move('trade-1', 5000, 98, 99);
    move('trade-1', 4000, 99, 99.5);
    const ends: JournalEvent[] = [
      { type: 'touch', tradeId: 'trade-2', touch: { kind: 'stop', t: 1500 } },
      { type: 'closeAsk', tradeId: 'trade-3', ask: { t: 1500, price: 101, btc: 1 } },
      { type: 'voidAsk', tradeId: 'trade-4', ask: { t: 1500, reason: 'x' } },
      { type: 'exit', tradeId: 'trade-5', exit: { kind: 'stop', t: 1500, price: 98, bestPct: 0, worstPct: -2, partial: false } },
    ];
    for (const end of ends) {
      const id = (end as { tradeId: string }).tradeId;
      store.append(open(id));
      store.append(end);
      move(id, 2000, 98, 99);
    }
    for (const s of [store, make()]) {
      expect(Object.fromEntries(s.trades().map((t) => [t.id, t.stopMoves]))).toEqual({ 'trade-1': [{ t: 5000, from: 98, to: 99 }], 'trade-2': [], 'trade-3': [], 'trade-4': [], 'trade-5': [] });
    }
  });

  it('a void line that breaks the rules does not count: too late, after the end or a close by hand, or never asked for', () => {
    const { make } = setup();
    const store = make();
    store.append(open('trade-1', 1000));
    store.append({ type: 'voidAsk', tradeId: 'trade-1', ask: { t: 1000 + 5 * 60_000 + 1, reason: 'x' } });
    store.append({ type: 'void', tradeId: 'trade-1' });
    store.append(open('trade-2', 1000));
    store.append({ type: 'voidAsk', tradeId: 'trade-2', ask: { t: 50_000, reason: 'x' } });
    store.append({ type: 'exit', tradeId: 'trade-2', exit: { kind: 'stop', t: 60_000, price: 98, bestPct: 0, worstPct: -2, partial: false } });
    store.append({ type: 'void', tradeId: 'trade-2' });
    store.append(open('trade-3', 1000));
    store.append({ type: 'void', tradeId: 'trade-3' });
    store.append(open('trade-4', 1000));
    store.append({ type: 'closeAsk', tradeId: 'trade-4', ask: { t: 2000, price: 101, btc: 1 } });
    store.append({ type: 'voidAsk', tradeId: 'trade-4', ask: { t: 3000, reason: 'x' } });
    store.append({ type: 'void', tradeId: 'trade-4' });
    store.append(open('trade-5', 1000));
    store.append({ type: 'voidAsk', tradeId: 'trade-5', ask: { t: 1000 + 5 * 60_000, reason: 'in time' } });
    store.append({ type: 'void', tradeId: 'trade-5' });
    for (const again of [store, make()]) {
      expect(again.trades().filter((t) => t.void).map((t) => [t.id, t.void])).toEqual([['trade-5', { t: 1000 + 5 * 60_000, reason: 'in time' }]]);
    }
  });

  it('files that exist but cannot be read are never written over', () => {
    const { make, main } = setup();
    make().append(open('trade-1'));
    const before = readFileSync(main, 'utf8');
    const fs: JournalFs = {
      ...realFs,
      readFileSync: (() => {
        throw new Error('EACCES');
      }) as unknown as JournalFs['readFileSync'],
    };
    const store = make(fs);
    expect(() => store.append(open('trade-2'))).toThrow(/could not be read/);
    expect(store.notices()[0]).toMatch(/EACCES/);
    expect(readFileSync(main, 'utf8')).toBe(before);
  });

  it('a line of a kind this version does not know is kept', () => {
    const { make, main } = setup();
    make().append(open('trade-1'));
    for (const path of [main, main.replace('journal.jsonl', 'journal.bak.jsonl')]) appendFileSync(path, '{"id":"x","n":2,"type":"later","tradeId":"trade-1"}\n');
    const store = make();
    store.append(open('trade-2'));
    expect(readFileSync(main, 'utf8')).toContain('"later"');
    expect(store.trades()).toHaveLength(2);
  });
});
