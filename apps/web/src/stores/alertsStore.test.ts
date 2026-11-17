import type { AlertEntry, AlertRule } from '@scalphelper/shared';
import { describe, expect, it, vi } from 'vitest';
import { createAlertsStore, type AlertsApi } from './alertsStore';

const entry = (seq: number, patch: Partial<AlertEntry> = {}): AlertEntry => ({
  seq,
  t: 1000 * seq,
  ruleId: 'r1',
  ruleName: 'Price',
  kind: 'price',
  symbol: 'HUMAUSDT_PERP',
  title: `HUMAUSDT crossed ${seq}`,
  silent: false,
  delivered: false,
  ...patch,
});
const rule = { id: 'setupLong', kind: 'setup', name: 'Long setup', enabled: true } as unknown as AlertRule;

function setup(options: { storage?: Partial<Storage> | null } = {}) {
  const calls = { get: 0, ack: [] as number[], history: [] as (number | undefined)[] };
  let rev = 3;
  let notices: string[] = [];
  const api: AlertsApi = {
    getAlerts: async () => {
      calls.get++;
      return { rev, rules: [rule], status: [{ ruleId: 'setupLong', cooldowns: [] }], notices };
    },
    getAlertHistory: async (before) => {
      calls.history.push(before);
      return before === undefined ? [entry(5), entry(4)] : [entry(3)];
    },
    ackAlerts: async (seq) => void calls.ack.push(seq),
  };
  const store = createAlertsStore({ api, storage: () => (options.storage === null ? null : ((options.storage ?? {}) as Storage)) });
  return { store, calls, setRev: (r: number) => (rev = r), setNotices: (n: string[]) => (notices = n) };
}

describe('alertsStore', () => {
  it('refresh reads rules, status and rev', async () => {
    const { store } = setup();
    await store.getState().refresh();
    expect(store.getState()).toMatchObject({ rev: 3, rules: [rule], status: [{ ruleId: 'setupLong' }] });
  });

  it('alertRules refetches only when the rev differs', async () => {
    const { store, calls, setRev } = setup();
    await store.getState().refresh();
    await store.getState().onRules(3);
    expect(calls.get).toBe(1);
    setRev(4);
    await store.getState().onRules(4);
    expect(calls.get).toBe(2);
    expect(store.getState().rev).toBe(4);
  });

  it('a new notice becomes a toast once and stays in the list', async () => {
    const { store, setNotices } = setup();
    setNotices(['alerts.json could not be read (x); set aside as y, defaults loaded']);
    await store.getState().refresh();
    await store.getState().refresh();
    expect(store.getState().notices).toHaveLength(1);
    expect(store.getState().toasts.map((t) => t.title)).toEqual(['alerts.json could not be read (x); set aside as y, defaults loaded']);
  });

  it('alertMissed sets the count, marks the entries, and adds no toast', () => {
    const { store } = setup();
    store.getState().onMissed({ type: 'alertMissed', count: 3, entries: [entry(1), entry(2), entry(3)] });
    expect(store.getState().missed).toBe(3);
    expect(store.getState().missedSeqs).toEqual([1, 2, 3]);
    expect(store.getState().history.map((e) => e.seq)).toEqual([3, 2, 1]);
    expect(store.getState().toasts).toEqual([]);
  });

  it('alertFired puts the entries first in the history', () => {
    const { store } = setup();
    store.getState().onMissed({ type: 'alertMissed', count: 1, entries: [entry(1)] });
    store.getState().onFired({ type: 'alertFired', entries: [entry(2), entry(3)] });
    expect(store.getState().history.map((e) => e.seq)).toEqual([3, 2, 1]);
  });

  it('ack sends the seq and clears the missed entries up to it', async () => {
    const { store, calls } = setup();
    store.getState().onMissed({ type: 'alertMissed', count: 3, entries: [entry(1), entry(2), entry(3)] });
    await store.getState().ack(2);
    expect(calls.ack).toEqual([2]);
    expect(store.getState().missed).toBe(1);
    expect(store.getState().missedSeqs).toEqual([3]);
  });

  it('history pages: the first page replaces, older pages append', async () => {
    const { store, calls } = setup();
    await store.getState().loadHistory();
    await store.getState().loadHistory(4);
    expect(calls.history).toEqual([undefined, 4]);
    expect(store.getState().history.map((e) => e.seq)).toEqual([5, 4, 3]);
  });

  it('mute is kept in the browser, and survives a storage that throws', () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) };
    const { store } = setup({ storage });
    store.getState().setMuted(true);
    expect(saved.get('scalphelper.alerts.muted')).toBe('1');
    const again = setup({ storage });
    expect(again.store.getState().muted).toBe(true);
    const throwing = { getItem: vi.fn(() => { throw new Error('denied'); }), setItem: vi.fn(() => { throw new Error('denied'); }) };
    const quiet = setup({ storage: throwing });
    expect(quiet.store.getState().muted).toBe(false);
    quiet.store.getState().setMuted(true);
    expect(quiet.store.getState().muted).toBe(true);
  });

  it('toasts: newest first, dismissed by id', () => {
    const { store } = setup();
    const a = store.getState().pushToast({ title: 'A' });
    store.getState().pushToast({ title: 'B' });
    expect(store.getState().toasts.map((t) => t.title)).toEqual(['B', 'A']);
    store.getState().dismissToast(a);
    expect(store.getState().toasts.map((t) => t.title)).toEqual(['B']);
  });
});
