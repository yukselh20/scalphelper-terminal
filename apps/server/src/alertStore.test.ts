import { ALERTS_EXPORT_FORMAT, SETUP_LONG_ID, SETUP_SHORT_ID, type AlertRule } from '@scalphelper/shared';
import * as realFs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertStore } from './alertStore';

const NOW = Date.UTC(2026, 10, 17, 9, 5, 7);
const HOUR = 3_600_000;
const ctx = { symbols: new Set(['HUMAUSDT_PERP', 'BTCUSDT_PERP']), lists: new Set(['signals']) };
const price = (level = 1, extra: Record<string, unknown> = {}) => ({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level }, ...extra });
const oi = (extra: Record<string, unknown> = {}) => ({ kind: 'oiChange', scope: { kind: 'market', market: 'crypto' }, ...extra });

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function setup(opts: { fs?: typeof realFs } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-alerts-'));
  dirs.push(dir);
  const logs: string[] = [];
  let n = 0;
  const make = () =>
    new AlertStore({ dir, log: (m) => logs.push(m), newId: () => `r${++n}`, now: () => Date.now(), ...(opts.fs ? { fs: opts.fs } : {}) });
  const file = () => JSON.parse(readFileSync(join(dir, 'alerts.json'), 'utf8'));
  return { dir, logs, make, file };
}

/** Counts how often alerts.json is replaced. */
function countingFs() {
  const counter = { writes: 0 };
  const fs = {
    ...realFs,
    renameSync: (from: realFs.PathLike, to: realFs.PathLike) => {
      if (String(to).endsWith('alerts.json')) counter.writes++;
      realFs.renameSync(from, to);
    },
  } as typeof realFs;
  return { fs, counter };
}

describe('AlertStore', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('starts with the two setup rules, rev 0 and ackSeq 0, and writes nothing', () => {
    const { dir, make } = setup();
    const store = make();
    store.load();
    expect(store.rules().map((r) => [r.id, r.enabled])).toEqual([
      [SETUP_LONG_ID, true],
      [SETUP_SHORT_ID, false],
    ]);
    expect(store.rev()).toBe(0);
    expect(store.ackSeq()).toBe(0);
    expect(store.loadProblem()).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('creates a rule with a new id and the time, written at once', () => {
    const { make, file } = setup();
    const store = make();
    store.load();
    const result = store.create(price(0.0102), ctx);
    expect(result).toMatchObject({ status: 200, rule: { id: 'r1', kind: 'price', createdAt: NOW, params: { level: 0.0102, direction: 'up', repeat: false } } });
    expect(store.rev()).toBe(1);
    expect(file()).toMatchObject({ version: 1, rev: 1, ackSeq: 0, cooldowns: {} });
    expect(file().rules).toHaveLength(3);
  });

  it('refuses a bad rule with 400 and the reason, and a setup rule (they are built in)', () => {
    const { make } = setup();
    const store = make();
    store.load();
    expect(store.create(oi({ params: { windowMin: 61 } }), ctx)).toEqual({ status: 400, error: 'Window (minutes): 5 to 60' });
    expect(store.create({ kind: 'setup', scope: { kind: 'market', market: 'all' } }, ctx).status).toBe(400);
    expect(store.rev()).toBe(0);
  });

  it('round-trips rules, cooldowns with divKey and ackSeq through the file', () => {
    const { make } = setup();
    const store = make();
    store.load();
    const created = store.create(price(2), ctx);
    if (created.status !== 200) throw new Error('not created');
    store.setCooldown(SETUP_LONG_ID, 'HUMAUSDT_PERP', NOW + 4 * HOUR, 'bull:1:2');
    store.setCooldown(created.rule.id, 'HUMAUSDT_PERP', NOW + HOUR);
    store.setLastSeq(17);
    store.ack(17);
    store.flush();
    const again = make();
    again.load();
    expect(again.rules()).toEqual(store.rules());
    expect(again.rev()).toBe(store.rev());
    expect(again.cooldown(SETUP_LONG_ID, 'HUMAUSDT_PERP')).toEqual({ untilMs: NOW + 4 * HOUR, divKey: 'bull:1:2' });
    expect(again.cooldown(created.rule.id, 'HUMAUSDT_PERP')).toEqual({ untilMs: NOW + HOUR });
    expect(again.cooldown(created.rule.id, 'BTCUSDT_PERP')).toBeUndefined();
    expect(again.ackSeq()).toBe(17);
  });

  it('keeps a rule whose coin was delisted or list deleted since it was saved', () => {
    const { make } = setup();
    const store = make();
    store.load();
    store.create(oi({ scope: { kind: 'list', listId: 'signals' } }), ctx);
    store.create(price(3), ctx);
    const again = make();
    again.load();
    expect(again.rules()).toHaveLength(4);
  });

  it('sets a bad file aside, loads the defaults, logs and reports it until restart', () => {
    const { dir, make, logs } = setup();
    writeFileSync(join(dir, 'alerts.json'), '{"version":');
    const store = make();
    store.load();
    expect(store.rules().map((r) => r.id)).toEqual([SETUP_LONG_ID, SETUP_SHORT_ID]);
    expect(readdirSync(dir)).toEqual(['alerts.bad-20261117-090507.json']);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^alerts\.json could not be read \(.+\); set aside as alerts\.bad-20261117-090507\.json, defaults loaded$/);
    expect(store.loadProblem()).toBe(logs[0]);
    // A save afterwards does not turn the bad file into a backup.
    store.create(price(1), ctx);
    expect(existsSync(join(dir, 'alerts.bak.json'))).toBe(false);
  });

  it('a bad file with a good backup loads the backup and says so', () => {
    const { dir, make, logs } = setup();
    const first = make();
    first.load();
    const created = first.create(price(2), ctx);
    first.setLastSeq(9);
    first.ack(9);
    first.setSeen(SETUP_LONG_ID, 'HUMAUSDT_PERP', 'bull:1:2');
    first.flush(); // the backup (the file before this write) now holds the rule and ackSeq
    writeFileSync(join(dir, 'alerts.json'), '{"version":');
    const store = make();
    store.load();
    expect(store.rules().map((r) => r.id)).toContain(created.status === 200 ? created.rule.id : '');
    expect(store.ackSeq()).toBe(9);
    expect(store.loadProblem()).toMatch(/^alerts\.json could not be read \(.+\); set aside as alerts\.bad-20261117-090507\.json, the backup alerts\.bak\.json loaded$/);
    expect(logs).toEqual([store.loadProblem()]);
  });

  it('refuses the 201st enabled rule; a disabled one is still accepted', () => {
    const { dir, make } = setup();
    // setupLong is enabled: 199 more make 200. Written at once: 199 flushed saves take seconds on Windows.
    const seed = make();
    seed.load();
    const rules = [...seed.rules(), ...Array.from({ length: 199 }, (_, i) => ({ ...price(i + 1), id: `s${i}`, createdAt: NOW }))];
    writeFileSync(join(dir, 'alerts.json'), JSON.stringify({ version: 1, rev: 1, rules, cooldowns: {}, ackSeq: 0 }));
    const store = make();
    store.load();
    expect(store.rules().filter((r) => r.enabled)).toHaveLength(200);
    expect(store.create(price(500), ctx)).toEqual({ status: 400, error: '200 alerts at most' });
    expect(store.create(price(500, { enabled: false }), ctx).status).toBe(200);
    // Switching that one on is refused too.
    const off = store.rules().at(-1)!;
    expect(store.replace(off.id, { ...off, enabled: true }, ctx)).toEqual({ status: 400, error: '200 alerts at most' });
  });

  it('removes a rule; setup rules refuse with 400, unknown ids 404', () => {
    const { make } = setup();
    const store = make();
    store.load();
    const created = store.create(price(1), ctx);
    if (created.status !== 200) throw new Error('not created');
    expect(store.remove(SETUP_LONG_ID)).toBe(400);
    expect(store.remove('nope')).toBe(404);
    expect(store.remove(created.rule.id)).toBe(200);
    expect(store.rules()).toHaveLength(2);
  });

  it('replaces a rule by id, keeping id and createdAt; a setup rule may change enabled, scope and params, never kind', () => {
    const { make } = setup();
    const store = make();
    store.load();
    const created = store.create(price(1), ctx);
    if (created.status !== 200) throw new Error('not created');
    vi.setSystemTime(NOW + 1000);
    const moved = store.replace(created.rule.id, { ...created.rule, id: 'other', createdAt: 5, params: { level: 2, direction: 'down', repeat: false } }, ctx);
    expect(moved).toMatchObject({ status: 200, rule: { id: created.rule.id, createdAt: NOW, params: { level: 2, direction: 'down' } } });
    expect(store.replace('nope', price(1), ctx)).toMatchObject({ status: 404 });
    const long = store.rules().find((r) => r.id === SETUP_LONG_ID)!;
    const changed = store.replace(SETUP_LONG_ID, { ...long, enabled: false, scope: { kind: 'market', market: 'all' }, params: { ...long.params, topN: 20 } }, ctx);
    expect(changed).toMatchObject({ status: 200, rule: { id: SETUP_LONG_ID, enabled: false, scope: { market: 'all' }, params: { topN: 20, side: 'long' } } });
    expect(store.replace(SETUP_LONG_ID, price(1), ctx).status).toBe(400);
    expect(store.replace(SETUP_LONG_ID, { ...long, params: { ...long.params, side: 'short' } }, ctx).status).toBe(400);
  });

  it('switching a fired one-shot back on clears firedAt', () => {
    const { make } = setup();
    const store = make();
    store.load();
    const created = store.create(price(1), ctx);
    if (created.status !== 200) throw new Error('not created');
    store.markFired(created.rule.id, NOW + 5);
    const fired = store.rules().find((r) => r.id === created.rule.id)!;
    expect(fired).toMatchObject({ enabled: false, firedAt: NOW + 5 });
    const on = store.replace(fired.id, { ...fired, enabled: true }, ctx);
    expect(on.status === 200 && on.rule.firedAt).toBeUndefined();
  });

  it('markFired switches a one-shot off, raises rev and tells listeners', () => {
    const { make, file } = setup();
    const store = make();
    store.load();
    const revs: number[] = [];
    store.onChange((rev) => revs.push(rev));
    const created = store.create(price(1), ctx);
    if (created.status !== 200) throw new Error('not created');
    store.markFired(created.rule.id, NOW + 7);
    expect(revs).toEqual([1, 2]);
    expect(file().rules.find((r: AlertRule) => r.id === created.rule.id)).toMatchObject({ enabled: false, firedAt: NOW + 7 });
  });

  it('writes cooldowns at most every 10 s; flush forces a write; expired ones are dropped', () => {
    const { fs, counter } = countingFs();
    const { make, file } = setup({ fs });
    const store = make();
    store.load();
    store.setCooldown(SETUP_LONG_ID, 'AUSDT_PERP', NOW + 1000);
    store.setCooldown(SETUP_LONG_ID, 'BUSDT_PERP', NOW + HOUR);
    expect(counter.writes).toBe(0);
    vi.advanceTimersByTime(9_999);
    expect(counter.writes).toBe(0);
    vi.advanceTimersByTime(1);
    expect(counter.writes).toBe(1);
    // A is expired by now: written without it.
    expect(Object.keys(file().cooldowns[SETUP_LONG_ID])).toEqual(['BUSDT_PERP']);
    store.setCooldown(SETUP_LONG_ID, 'CUSDT_PERP', NOW + HOUR);
    store.flush();
    expect(counter.writes).toBe(2);
    vi.advanceTimersByTime(20_000);
    expect(counter.writes).toBe(2);
    store.flush();
    expect(counter.writes).toBe(2);
  });

  it('keeps the setup fired-state apart from cooldowns: kept past cooldown end and saves, cleared per rule', () => {
    const { make, file } = setup();
    const store = make();
    store.load();
    store.setCooldown(SETUP_LONG_ID, 'HUMAUSDT_PERP', NOW + HOUR, 'hiddenBull:111:222');
    store.setSeen(SETUP_LONG_ID, 'HUMAUSDT_PERP', 'hiddenBull:111:222');
    store.flush();
    vi.advanceTimersByTime(2 * HOUR);
    store.setLastSeq(1);
    store.ack(1);
    expect(file().cooldowns).toEqual({});
    const again = make();
    again.load();
    expect(again.seen(SETUP_LONG_ID, 'HUMAUSDT_PERP')).toBe('hiddenBull:111:222');
    again.setSeen(SETUP_LONG_ID, 'HUMAUSDT_PERP', undefined);
    expect(again.seen(SETUP_LONG_ID, 'HUMAUSDT_PERP')).toBeUndefined();
    again.setSeen(SETUP_SHORT_ID, 'BTCUSDT_PERP', 'bear:1:2');
    again.clearSeen(SETUP_SHORT_ID);
    expect(again.seen(SETUP_SHORT_ID, 'BTCUSDT_PERP')).toBeUndefined();
  });

  it('a file without fired-state takes it from the setup cooldowns divKey', () => {
    const { dir, make } = setup();
    const old = make();
    old.load();
    old.setCooldown(SETUP_LONG_ID, 'HUMAUSDT_PERP', NOW + HOUR, 'bull:1:2');
    old.flush();
    const raw = JSON.parse(readFileSync(join(dir, 'alerts.json'), 'utf8'));
    delete raw.seen;
    writeFileSync(join(dir, 'alerts.json'), JSON.stringify(raw));
    const store = make();
    store.load();
    expect(store.seen(SETUP_LONG_ID, 'HUMAUSDT_PERP')).toBe('bull:1:2');
  });

  it('the history counter is written at once and kept; ack is clamped to it', () => {
    const { make } = setup();
    const store = make();
    store.load();
    expect(store.lastSeq()).toBe(0);
    store.setLastSeq(5);
    store.ack(99);
    expect(store.ackSeq()).toBe(5);
    const again = make();
    again.load();
    expect(again.lastSeq()).toBe(5);
    expect(again.ackSeq()).toBe(5);
  });

  it('ack only moves forward and is written at once', () => {
    const { fs, counter } = countingFs();
    const { make } = setup({ fs });
    const store = make();
    store.load();
    store.setLastSeq(10);
    expect(counter.writes).toBe(1);
    store.ack(10);
    store.ack(4);
    expect(store.ackSeq()).toBe(10);
    expect(counter.writes).toBe(2);
  });

  it('imports: adds, replaces by id, refuses bad rules; setup ids kept; no cooldowns', () => {
    const { make } = setup();
    const store = make();
    store.load();
    const existing = store.create(price(1), ctx);
    if (existing.status !== 200) throw new Error('not created');
    store.setCooldown(existing.rule.id, 'HUMAUSDT_PERP', NOW + HOUR);
    const long = store.rules().find((r) => r.id === SETUP_LONG_ID)!;
    const revs: number[] = [];
    store.onChange((rev) => revs.push(rev));
    const result = store.importRules(
      {
        format: ALERTS_EXPORT_FORMAT,
        version: 1,
        rules: [
          { ...existing.rule, params: { level: 9, direction: 'up', repeat: false } },
          { ...long, params: { ...long.params, topN: 7 } },
          oi({ id: 'mine', name: 'OI jump' }),
          oi(),
          oi({ scope: { kind: 'list', listId: 'x' } }),
          { ...price(4), id: 'fired', enabled: false, firedAt: NOW - 5 },
        ],
        cooldowns: { [existing.rule.id]: { HUMAUSDT_PERP: { untilMs: 1 } } },
      },
      ctx,
    );
    expect(result.replaced).toEqual([existing.rule.id, SETUP_LONG_ID]);
    expect(result.added).toEqual(['mine', 'r2', 'fired']);
    expect(result.refused).toEqual([{ error: "unknown list 'x'" }]);
    expect(store.rules().find((r) => r.id === SETUP_LONG_ID)!.params).toMatchObject({ topN: 7 });
    expect(store.rules().find((r) => r.id === 'fired')).toMatchObject({ enabled: false, firedAt: NOW - 5 });
    expect(store.cooldown(existing.rule.id, 'HUMAUSDT_PERP')).toEqual({ untilMs: NOW + HOUR });
    expect(revs).toEqual([store.rev()]);
  });

  it('import of something else refuses as a whole', () => {
    const { make } = setup();
    const store = make();
    store.load();
    expect(store.importRules({ format: 'scalphelper-workspace', version: 2 }, ctx)).toEqual({ added: [], replaced: [], refused: [{ error: 'not a ScalpHelper alerts file' }] });
    expect(store.rev()).toBe(0);
  });
});
