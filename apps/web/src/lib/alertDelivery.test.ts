import type { AlertEntry } from '@scalphelper/shared';
import { describe, expect, it, vi } from 'vitest';
import { createAlertsStore } from '../stores/alertsStore';
import { createDelivery, type AudioContextLike, type BroadcastChannelLike, type NotificationLike } from './alertDelivery';

const entry = (seq: number, patch: Partial<AlertEntry> = {}): AlertEntry => ({
  seq,
  t: 0,
  ruleId: 'r1',
  ruleName: 'Price',
  kind: 'price',
  symbol: 'HUMAUSDT_PERP',
  title: 'HUMAUSDT 0.01023 crossed 0.01020 ↑',
  silent: false,
  delivered: true,
  ...patch,
});

/** BroadcastChannel stand-in: what one member posts reaches the others at once. */
function hub() {
  const members: { me: BroadcastChannelLike; cb: ((data: unknown) => void) | null }[] = [];
  return () => {
    const member: { me: BroadcastChannelLike; cb: ((data: unknown) => void) | null } = {
      cb: null,
      me: {
        postMessage: (data) => {
          for (const other of members) if (other !== member) other.cb?.(data);
        },
        listen: (cb) => void (member.cb = cb),
      },
    };
    members.push(member);
    return member.me;
  };
}

function fakeAudio() {
  const started: number[] = [];
  let resumed = 0;
  const ctx: AudioContextLike = {
    currentTime: 0,
    destination: {},
    state: 'running',
    resume: async () => void resumed++,
    createOscillator: () => {
      const osc = { frequency: { value: 0 }, type: 'sine', connect: (n: unknown) => n, start: () => void started.push(osc.frequency.value), stop: () => {} };
      return osc;
    },
    createGain: () => ({ gain: { value: 1 }, connect: (n: unknown) => n }),
  };
  return { ctx, started, resumed: () => resumed };
}

function fakeNotify(permission: NotificationPermission | 'unsupported' = 'granted') {
  const shown: { title: string; options: { body: string; tag: string }; click: () => void }[] = [];
  let asked = 0;
  const notify: NotificationLike = {
    permission: () => permission,
    request: async () => {
      asked++;
      permission = 'granted';
      return 'granted';
    },
    show: (title, options, click) => void shown.push({ title, options, click }),
  };
  return { notify, shown, asked: () => asked, setPermission: (p: NotificationPermission) => (permission = p) };
}

function windowOf(channel: () => BroadcastChannelLike, clock: { t: number }, permission?: NotificationPermission) {
  const store = createAlertsStore({ api: { getAlerts: async () => ({ rev: 0, rules: [], status: [], notices: [] }), getAlertHistory: async () => [], ackAlerts: async () => {} }, storage: () => null });
  const audio = fakeAudio();
  const notes = fakeNotify(permission);
  const opened: string[] = [];
  const acked: number[] = [];
  const focus = vi.fn();
  const delivery = createDelivery({
    store,
    open: (s) => opened.push(s),
    ack: (seq) => acked.push(seq),
    focus,
    now: () => clock.t,
    channel: channel(),
    audio: () => audio.ctx,
    notify: notes.notify,
  });
  return { store, audio, notes, opened, acked, focus, delivery };
}

describe('alert delivery', () => {
  it('never asks for notification permission by itself', () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock, 'default');
    w.delivery.deliver([entry(1)]);
    expect(w.notes.asked()).toBe(0);
  });

  it('askPermission asks once while the answer is "default", never once denied', async () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock, 'default');
    await w.delivery.askPermission();
    await w.delivery.askPermission();
    expect(w.notes.asked()).toBe(1);
    expect(w.store.getState().permission).toBe('granted');
    const denied = windowOf(hub(), clock, 'denied');
    await denied.delivery.askPermission();
    expect(denied.notes.asked()).toBe(0);
    expect(denied.store.getState().permission).toBe('denied');
  });

  it('plays nothing before the first click unlocks the sound', async () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock);
    w.delivery.deliver([entry(1)]);
    expect(w.audio.started).toEqual([]);
    expect(w.store.getState().soundUnlocked).toBe(false);
    await w.delivery.unlockAudio();
    expect(w.audio.resumed()).toBe(1);
    expect(w.store.getState().soundUnlocked).toBe(true);
    w.delivery.deliver([entry(2)]);
    expect(w.audio.started).toEqual([740]);
  });

  it('a setup alert has its own two tones; muted plays nothing', async () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock);
    await w.delivery.unlockAudio();
    w.delivery.deliver([entry(1, { kind: 'setup', ruleId: 'setupLong', title: 'Long setup · HUMAUSDT' })]);
    expect(w.audio.started).toEqual([880, 660]);
    w.store.getState().setMuted(true);
    w.delivery.deliver([entry(2)]);
    expect(w.audio.started).toEqual([880, 660]);
  });

  it('two windows: one tone and one notification, from the most recently focused one; both show the toast', async () => {
    const channel = hub();
    const clock = { t: 1 };
    const a = windowOf(channel, clock);
    clock.t = 2;
    const b = windowOf(channel, clock);
    await a.delivery.unlockAudio();
    await b.delivery.unlockAudio();
    clock.t = 3;
    a.delivery.focusClaim();
    for (const w of [a, b]) w.delivery.deliver([entry(7)]);
    expect(a.audio.started).toEqual([740]);
    expect(b.audio.started).toEqual([]);
    expect(a.notes.shown).toHaveLength(1);
    expect(b.notes.shown).toHaveLength(0);
    expect(a.store.getState().toasts).toHaveLength(1);
    expect(b.store.getState().toasts).toHaveLength(1);
    clock.t = 4;
    b.delivery.focusClaim();
    for (const w of [a, b]) w.delivery.deliver([entry(8)]);
    expect(b.notes.shown).toHaveLength(1);
    expect(a.notes.shown).toHaveLength(1);
  });

  it('lease: the delivering window beats every 3 s and keeps it; once it goes quiet another takes over without focus', async () => {
    const channel = hub();
    const clock = { t: 1000 };
    const a = windowOf(channel, clock);
    clock.t = 2000;
    const b = windowOf(channel, clock); // the newest delivers
    await a.delivery.unlockAudio();
    for (let i = 0; i < 5; i++) {
      clock.t += 3000;
      a.delivery.tick();
      b.delivery.tick();
    }
    a.delivery.deliver([entry(1)]);
    expect(a.audio.started).toEqual([]);
    // b's page is frozen: no more beats.
    for (let i = 0; i < 3; i++) {
      clock.t += 3000;
      a.delivery.tick();
    }
    a.delivery.deliver([entry(2)]);
    expect(a.audio.started).toEqual([740]);
    expect(a.focus).not.toHaveBeenCalled();
  });

  it('M3 ruling: three windows all show the toast; only the holder of the lease plays the tone and notifies', async () => {
    const channel = hub();
    const clock = { t: 1000 };
    const windows = [0, 1, 2].map(() => {
      clock.t += 1000;
      return windowOf(channel, clock);
    });
    for (const w of windows) await w.delivery.unlockAudio();
    for (const w of windows) w.delivery.deliver([entry(5)]);
    expect(windows.map((w) => w.store.getState().toasts.length)).toEqual([1, 1, 1]);
    expect(windows.map((w) => w.audio.started.length)).toEqual([0, 0, 1]);
    expect(windows.map((w) => w.notes.shown.length)).toEqual([0, 0, 1]);
  });

  it('lease: a delivering window that closes hands over at once', async () => {
    const channel = hub();
    const clock = { t: 1000 };
    const a = windowOf(channel, clock);
    clock.t = 2000;
    const b = windowOf(channel, clock);
    const c = windowOf(channel, clock);
    for (const w of [a, b, c]) await w.delivery.unlockAudio();
    const leader = [b, c].find((w) => (w.delivery.deliver([entry(1)]), w.audio.started.length === 1))!;
    leader.delivery.release();
    const rest = [a, b, c].filter((w) => w !== leader);
    for (const w of rest) w.delivery.deliver([entry(2)]);
    expect(rest.map((w) => w.audio.started.filter((f) => f === 740).length).reduce((x, y) => x + y)).toBe(1);
  });

  it('the notification carries the seq of the last entry as its tag; a click focuses, opens the coin and acks', () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock);
    w.delivery.deliver([entry(11), entry(12, { symbol: 'BTCUSDT_PERP' })], 'OI +5 % / 15m · 2 coins: HUMAUSDT, BTCUSDT');
    const shown = w.notes.shown[0]!;
    expect(shown.title).toBe('OI +5 % / 15m · 2 coins: HUMAUSDT, BTCUSDT');
    expect(shown.options.tag).toBe('12');
    shown.click();
    expect(w.focus).toHaveBeenCalled();
    expect(w.opened).toEqual(['HUMAUSDT_PERP']);
    expect(w.acked).toEqual([12]);
  });

  it('a setup notification lists the five conditions in its body', () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock);
    const conditions = [
      { label: 'Top gainer', held: true, text: '#3 of 412 crypto · +38.2 %' },
      { label: 'Volume', held: true, text: '#7 of 412 · $412M' },
    ];
    w.delivery.deliver([entry(1, { kind: 'setup', title: 'Long setup · HUMAUSDT', conditions })]);
    expect(w.notes.shown[0]!.options.body).toBe('✓ Top gainer #3 of 412 crypto · +38.2 %\n✓ Volume #7 of 412 · $412M');
  });

  it('no notification without permission: toast and sound only', async () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock, 'denied');
    await w.delivery.unlockAudio();
    w.delivery.deliver([entry(1)]);
    expect(w.notes.shown).toEqual([]);
    expect(w.audio.started).toEqual([740]);
    expect(w.store.getState().toasts).toHaveLength(1);
  });

  it('a toast for a setup alert carries its condition lines; a group its title', () => {
    const clock = { t: 1 };
    const w = windowOf(hub(), clock);
    w.delivery.deliver([entry(1), entry(2)], 'Funding at or below −0.050 % / 8h · 2 coins: A, B');
    expect(w.store.getState().toasts[0]).toMatchObject({ title: 'Funding at or below −0.050 % / 8h · 2 coins: A, B', symbol: 'HUMAUSDT_PERP', seq: 2 });
  });
});
