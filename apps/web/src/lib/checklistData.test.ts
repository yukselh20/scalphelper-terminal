import type { Need } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { CHECKLIST_START_DELAY_MS, RATIO_1H_DELAY_MS, createChecklistData, type ChecklistFeed } from './checklistData';

interface Call {
  path: string;
  signal: AbortSignal;
  resolve(body: unknown): void;
  reject(err: unknown): void;
}

const C4H: Need = { kind: 'candles', tf: '4h' };
const C1D: Need = { kind: 'candles', tf: '1d' };
const OI4H: Need = { kind: 'oi', tf: '4h' };
const ROW: Need = { kind: 'row' };
const H4 = 14_400;
/** 00:00 UTC on 2026-11-16: the 4h bar forming at the default setup time. */
const DAY = Date.UTC(2026, 10, 16) / 1000;
/** `n` 4h bars, the last one opening at `last` (seconds). */
const bars = (n: number, last = DAY) => Array.from({ length: n }, (_, i) => ({ t: last - (n - 1 - i) * H4, o: 1, h: 1, l: 1, c: 1, v: 1 }));

function setup(startMs = Date.UTC(2026, 10, 16, 3, 59, 0)) {
  let now = startMs;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const calls: Call[] = [];
  const feeds: ChecklistFeed[] = [];
  const fetch = ((path: string, signal?: AbortSignal) =>
    new Promise((resolve, reject) => {
      calls.push({ path, signal: signal!, resolve: (body) => resolve({ body, cache: 'miss' }), reject });
    })) as any;
  const data = createChecklistData(
    {
      fetch,
      now: () => now,
      setTimer: (fn, ms) => {
        const id = nextId++;
        timers.set(id, { at: now + ms, fn });
        return id;
      },
      clearTimer: (t) => void timers.delete(t as number),
    },
    (feed) => feeds.push(feed),
  );
  /** Moves the clock forward, running each timer that falls due, in order. */
  const advance = async (ms: number) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = Math.max(now, due[1].at);
      due[1].fn();
      await flush();
    }
    now = end;
  };
  /** The computer sleeps: the clock jumps and the timers that fell due run late, all at once. */
  const sleep = async (ms: number) => {
    now += ms;
    await advance(0);
  };
  const flush = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const pending = () => calls.filter((c) => !c.signal.aborted);
  const call = (part: string) => calls.filter((c) => c.path.includes(part)).at(-1)!;
  return { data, calls, feeds, advance, sleep, flush, pending, call, timers: () => [...timers.values()].map((t) => t.at), now: () => now };
}

describe('checklistData', () => {
  it('fetches each need once, candles with bg=1 and OI with lane=preload, never without a background marker', async () => {
    const t = setup();
    t.data.show('THEUSDT_PERP', [ROW, C4H, C1D, OI4H, C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    expect(t.calls.map((c) => c.path).sort()).toEqual([
      '/api/v1/candles?symbol=THEUSDT_PERP&interval=1d&limit=499&bg=1',
      '/api/v1/candles?symbol=THEUSDT_PERP&interval=4h&limit=499&bg=1',
      '/api/v1/oi-history?symbol=THEUSDT_PERP&interval=4h&lane=preload&raw=1',
    ]);
    for (const c of t.calls) expect(/bg=1|lane=preload/.test(c.path)).toBe(true);
  });

  it('waits CHECKLIST_START_DELAY_MS before fetching, and fetches nothing for a coin that was stepped past', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS - 1);
    expect(t.calls).toHaveLength(0);
    t.data.show('BUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    expect(t.calls.map((c) => c.path)).toEqual(['/api/v1/candles?symbol=BUSDT_PERP&interval=4h&limit=499&bg=1']);
  });

  it("keeps the old coin's feed, marked stale, until the new coin is ready", async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C4H, OI4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3));
    await t.flush();
    expect(t.feeds.filter((f) => f.symbolId === 'AUSDT_PERP')).toEqual([]); // not ready until every need has settled
    t.call('/oi-history').resolve([{ t: 0, oi: 5 }]);
    await t.flush();
    const a = t.feeds.at(-1)!;
    expect(a).toEqual({ symbolId: 'AUSDT_PERP', stale: false, candles: { '4h': bars(3) }, oi: { '4h': [{ t: 0, oi: 5 }] }, reasons: {}, ratios: {}, fundingHist: null });

    t.data.show('BUSDT_PERP', [C4H, OI4H]);
    expect(t.feeds.at(-1)).toEqual({ ...a, stale: true });
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('symbol=BUSDT_PERP&interval=4h&limit').resolve(bars(2));
    await t.flush();
    expect(t.feeds.at(-1)!.symbolId).toBe('AUSDT_PERP');
    t.call('/oi-history?symbol=BUSDT_PERP').resolve([]);
    await t.flush();
    expect(t.feeds.at(-1)).toEqual({ symbolId: 'BUSDT_PERP', stale: false, candles: { '4h': bars(2) }, oi: { '4h': [] }, reasons: {}, ratios: {}, fundingHist: null });
  });

  it('drops a reply that arrives for the previous coin', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const late = t.call('AUSDT_PERP');
    t.data.show('BUSDT_PERP', [C4H]);
    late.resolve(bars(9));
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('BUSDT_PERP').resolve(bars(2));
    await t.flush();
    expect(t.feeds.some((f) => f.candles['4h']?.length === 9)).toBe(false);
    expect(t.feeds.at(-1)).toMatchObject({ symbolId: 'BUSDT_PERP', stale: false, candles: { '4h': bars(2) } });
  });

  it('aborts in-flight requests on a new coin and on dispose', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C4H, OI4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const first = [...t.calls];
    t.data.show('BUSDT_PERP', [C4H]);
    expect(first.every((c) => c.signal.aborted)).toBe(true);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const second = t.call('BUSDT_PERP');
    expect(second.signal.aborted).toBe(false);
    const emitted = t.feeds.length;
    t.data.dispose();
    expect(second.signal.aborted).toBe(true);
    expect(t.timers()).toEqual([]);
    second.resolve(bars(2));
    await t.flush();
    expect(t.feeds.length).toBe(emitted);
  });

  it('a 503 on OI sets the reason and retries after retryInMs; candles are still delivered', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C4H, OI4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3));
    t.call('/oi-history').reject(new ApiError('OI history waiting for Binance limit', 503, 42_000));
    await t.flush();
    expect(t.feeds.at(-1)).toEqual({ symbolId: 'AUSDT_PERP', stale: false, candles: { '4h': bars(3) }, oi: {}, reasons: { 'oi:4h': 'waiting for Binance limit' }, ratios: {}, fundingHist: null });
    const before = t.calls.length;
    await t.advance(41_999);
    expect(t.calls.length).toBe(before);
    await t.advance(1);
    expect(t.calls.length).toBe(before + 1);
    t.call('/oi-history').resolve([{ t: 0, oi: 1 }]);
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ oi: { '4h': [{ t: 0, oi: 1 }] }, reasons: {} });
  });

  it('a 503 with a short retry time waits at least 5 s', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [OI4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/oi-history').reject(new ApiError('limit', 503, 1000));
    await t.flush();
    await t.advance(4999);
    expect(t.calls).toHaveLength(1);
    await t.advance(1);
    expect(t.calls).toHaveLength(2);
  });

  it('a failed candle fetch sets "no data" and retries with backoff 3 s, 6 s, … up to 30 s', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C1D]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const gaps: number[] = [];
    let last = t.now();
    for (let i = 0; i < 6; i++) {
      t.call('/candles').reject(new Error('Backend offline'));
      await t.flush();
      expect(t.feeds.at(-1)!.reasons).toEqual({ 'candles:1d': 'no data' });
      const count = t.calls.length;
      while (t.calls.length === count) await t.advance(1000);
      gaps.push(t.now() - last);
      last = t.now();
    }
    expect(gaps).toEqual([3000, 6000, 12_000, 24_000, 30_000, 30_000]);
  });

  it('a 404 sets "no data" and does not retry', async () => {
    const t = setup();
    t.data.show('GONEUSDT_PERP', [C1D]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').reject(new ApiError('Unknown symbol', 404));
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ symbolId: 'GONEUSDT_PERP', stale: false, reasons: { 'candles:1d': 'no data' } });
    await t.advance(120_000);
    expect(t.calls).toHaveLength(1);
  });

  it('refetches a timeframe 2 s after its bar closes', async () => {
    const t = setup(Date.UTC(2026, 10, 16, 3, 59, 0));
    t.data.show('AUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3));
    await t.flush();
    expect(Math.min(...t.timers())).toBe(Date.UTC(2026, 10, 16, 4, 0, 2));
    await t.advance(Date.UTC(2026, 10, 16, 4, 0, 2) - t.now() - 1);
    expect(t.calls).toHaveLength(1);
    await t.advance(1);
    expect(t.calls).toHaveLength(2);
    expect(t.calls[1]!.path).toBe('/api/v1/candles?symbol=AUSDT_PERP&interval=4h&limit=499&bg=1');
    t.calls[1]!.resolve(bars(4, DAY + H4));
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ stale: false, candles: { '4h': bars(4, DAY + H4) } });
    expect(Math.min(...t.timers())).toBe(Date.UTC(2026, 10, 16, 8, 0, 2));
  });

  it('takes the next weekly close from the last bar (Binance weeks open on Monday), not from the epoch', async () => {
    const W1: Need = { kind: 'candles', tf: '1w' };
    const monday = Date.UTC(2026, 10, 16) / 1000; // 2026-11-16 is a Monday
    const t = setup(Date.UTC(2026, 10, 19, 12, 0, 0)); // Thursday
    t.data.show('AUSDT_PERP', [W1]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('interval=1w').resolve([{ t: monday - 7 * 86_400, o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: monday, o: 1, h: 1, l: 1, c: 1, v: 1 }]);
    await t.flush();
    expect(Math.min(...t.timers())).toBe(Date.UTC(2026, 10, 23, 0, 0, 2));
  });

  it('takes the next monthly close as the first of the next UTC month', async () => {
    const MO: Need = { kind: 'candles', tf: '1mo' };
    const t = setup(Date.UTC(2026, 10, 20, 12, 0, 0));
    t.data.show('AUSDT_PERP', [MO]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('interval=1mo').resolve([{ t: Date.UTC(2026, 9, 1) / 1000, o: 1, h: 1, l: 1, c: 1, v: 1 }, { t: Date.UTC(2026, 10, 1) / 1000, o: 1, h: 1, l: 1, c: 1, v: 1 }]);
    await t.flush();
    expect(Math.min(...t.timers())).toBe(Date.UTC(2026, 11, 1, 0, 0, 2));
  });

  it('after a sleep, refetches every timeframe whose close has passed, not only the one the timer was set for', async () => {
    const H1: Need = { kind: 'candles', tf: '1h' };
    const t = setup(Date.UTC(2026, 10, 16, 2, 30, 0));
    t.data.show('AUSDT_PERP', [H1, C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const hourly = Array.from({ length: 3 }, (_, i) => ({ t: DAY + i * 3600, o: 1, h: 1, l: 1, c: 1, v: 1 })); // last opens 02:00
    t.call('interval=1h').resolve(hourly);
    t.call('interval=4h').resolve(bars(3));
    await t.flush();
    const before = t.calls.length;
    await t.sleep(2 * 3_600_000); // wakes at 04:30: the 03:00 timer runs now, after the 4h close too
    expect(t.calls.slice(before).map((c) => c.path.match(/interval=(\w+)/)![1]).sort()).toEqual(['1h', '4h']);
  });

  it('asks again after 5 s when the refetch after a close still ends with the same bar', async () => {
    const t = setup(Date.UTC(2026, 10, 16, 3, 59, 0));
    t.data.show('AUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3));
    await t.flush();
    await t.advance(Date.UTC(2026, 10, 16, 4, 0, 2) - t.now());
    t.calls.at(-1)!.resolve(bars(3)); // the server does not have the new bar yet
    await t.flush();
    expect(Math.min(...t.timers())).toBe(Date.UTC(2026, 10, 16, 4, 0, 7));
    await t.advance(5000);
    expect(t.calls).toHaveLength(3);
    t.calls.at(-1)!.resolve(bars(4, DAY + H4));
    await t.flush();
    expect(Math.min(...t.timers())).toBe(Date.UTC(2026, 10, 16, 8, 0, 2));
  });

  it('refetches OI after 10 s, 20 s and 40 s while the bar that just closed has no OI point, then gives up with a reason', async () => {
    const t = setup(Date.UTC(2026, 10, 16, 4, 0, 0));
    t.data.show('AUSDT_PERP', [C4H, OI4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3, DAY + H4)); // the bar at DAY just closed
    t.call('/oi-history').resolve([{ t: DAY - H4, oi: 5 }]);
    await t.flush();
    const oiCalls = () => t.calls.filter((c) => c.path.includes('/oi-history'));
    expect(t.feeds.at(-1)!.reasons).toEqual({});
    for (const wait of [10_000, 20_000, 40_000]) {
      const before = oiCalls().length;
      await t.advance(wait - 1);
      expect(oiCalls()).toHaveLength(before);
      await t.advance(1);
      expect(oiCalls()).toHaveLength(before + 1);
      expect(oiCalls().at(-1)!.path).toContain('lane=preload');
      oiCalls().at(-1)!.resolve([{ t: DAY - H4, oi: 5 }]);
      await t.flush();
    }
    await t.advance(120_000);
    expect(oiCalls()).toHaveLength(4);
    expect(t.feeds.at(-1)!.reasons).toEqual({ 'oi:4h': 'no OI for this window' });
  });

  it('stops refetching OI once the point of the bar that just closed arrives', async () => {
    const t = setup(Date.UTC(2026, 10, 16, 4, 0, 0));
    t.data.show('AUSDT_PERP', [C4H, OI4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3, DAY + H4));
    t.call('/oi-history').resolve([{ t: DAY - H4, oi: 5 }]);
    await t.flush();
    await t.advance(10_000);
    t.call('/oi-history').resolve([{ t: DAY - H4, oi: 5 }, { t: DAY, oi: 6 }]);
    await t.flush();
    await t.advance(120_000);
    expect(t.calls.filter((c) => c.path.includes('/oi-history'))).toHaveLength(2);
    expect(t.feeds.at(-1)!.oi['4h']).toEqual([{ t: DAY - H4, oi: 5 }, { t: DAY, oi: 6 }]);
  });

  it('delivers a reply that was in flight when the rows changed, and keeps refreshing that need', async () => {
    const t = setup(Date.UTC(2026, 10, 16, 3, 59, 0));
    t.data.show('AUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const first = t.call('interval=4h');
    t.data.show('AUSDT_PERP', [{ kind: 'candles', tf: '4h' }, C1D]); // new need objects, same 4h key
    expect(first.signal.aborted).toBe(false);
    first.resolve(bars(3));
    t.call('interval=1d').resolve(bars(2));
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ symbolId: 'AUSDT_PERP', stale: false, candles: { '4h': bars(3), '1d': bars(2) } });
    const before = t.calls.filter((c) => c.path.includes('interval=4h')).length;
    await t.advance(Date.UTC(2026, 10, 16, 4, 0, 2) - t.now());
    expect(t.calls.filter((c) => c.path.includes('interval=4h'))).toHaveLength(before + 1);
  });

  it('fetches only what is new when the needs change for the same coin', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [C4H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('/candles').resolve(bars(3));
    await t.flush();
    t.data.show('AUSDT_PERP', [C4H, { kind: 'candles', tf: '1h' }, { kind: 'oi', tf: '1h' }]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    expect(t.calls.slice(1).map((c) => c.path).sort()).toEqual([
      '/api/v1/candles?symbol=AUSDT_PERP&interval=1h&limit=499&bg=1',
      '/api/v1/oi-history?symbol=AUSDT_PERP&interval=1h&lane=preload&raw=1',
    ]);
    expect(t.feeds.at(-1)!.stale).toBe(false);
    t.data.show('AUSDT_PERP', [{ kind: 'candles', tf: '1h' }]);
    expect(t.calls.filter((c) => c.path.includes('interval=1h&lane')).every((c) => c.signal.aborted)).toBe(true);
    expect(t.feeds.at(-1)!.candles).not.toHaveProperty('4h');
  });
});

const LS5: Need = { kind: 'ratio', ratio: 'longShort', period: '5m' };
const LS1H: Need = { kind: 'ratio', ratio: 'longShort', period: '1h' };
const TT5: Need = { kind: 'ratio', ratio: 'topTraders', period: '5m' };
const TT1H: Need = { kind: 'ratio', ratio: 'topTraders', period: '1h' };
const EX5: Need = { kind: 'ratio', ratio: 'exposure', period: '5m' };
const FH: Need = { kind: 'fundingHist' };
const DEPTH: Need = { kind: 'depth' };
const points = [{ t: 1, long: 0.6, short: 0.4 }];
/** 12:03:09.700 UTC: the start delay ends at 12:03:10. */
const T120310 = Date.UTC(2026, 10, 16, 12, 3, 10) - CHECKLIST_START_DELAY_MS;

describe('checklistData: Milestone 3 needs', () => {
  it('fetches a ratio need after the start delay into feed.ratios', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5]);
    await t.advance(CHECKLIST_START_DELAY_MS - 1);
    expect(t.calls).toHaveLength(0);
    await t.advance(1);
    expect(t.calls.map((c) => c.path)).toEqual(['/api/v1/ratio?symbol=AUSDT_PERP&kind=longShort&period=5m']);
    t.calls[0]!.resolve(points);
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ symbolId: 'AUSDT_PERP', stale: false, ratios: { 'longShort:5m': points } });
  });

  it('fetches funding samples into feed.fundingHist, and never fetches depth', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [FH, DEPTH]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    expect(t.calls.map((c) => c.path)).toEqual(['/api/v1/funding-trend?symbol=AUSDT_PERP']);
    t.calls[0]!.resolve([{ t: 60_000, rate: 0.01 }]);
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ symbolId: 'AUSDT_PERP', fundingHist: [{ t: 60_000, rate: 0.01 }] });
  });

  it('first fetches go candles and OI, then 5m ratios, then funding samples', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [FH, EX5, OI4H, LS5, C4H, ROW, DEPTH]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    expect(t.calls.map((c) => c.path.split('?')[0] + ' ' + (c.path.match(/kind=\w+/)?.[0] ?? ''))).toEqual([
      '/api/v1/oi-history ',
      '/api/v1/candles ',
      '/api/v1/ratio kind=exposure',
      '/api/v1/ratio kind=longShort',
      '/api/v1/funding-trend ',
    ]);
  });

  it('refetches a 5m ratio at the next 5-minute mark + 25 s, a 1h one at the next hour + 25 s', async () => {
    const t = setup(T120310);
    t.data.show('AUSDT_PERP', [LS5, LS1H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('period=5m').resolve(points);
    await t.flush();
    await t.advance(Date.UTC(2026, 10, 16, 12, 3, 11, 700) - t.now()); // 2 s after show
    t.call('period=1h').resolve(points);
    await t.flush();
    const count = (part: string) => t.calls.filter((c) => c.path.includes(part)).length;
    await t.advance(Date.UTC(2026, 10, 16, 12, 5, 25) - 1 - t.now());
    expect(count('period=5m')).toBe(1);
    await t.advance(1);
    expect(count('period=5m')).toBe(2);
    t.call('period=5m').resolve(points);
    await t.flush();
    await t.advance(Date.UTC(2026, 10, 16, 13, 0, 25) - 1 - t.now());
    expect(count('period=1h')).toBe(1);
    await t.advance(1);
    expect(count('period=1h')).toBe(2);
  });

  it('refetches funding samples at the next minute + 2 s', async () => {
    const t = setup(T120310);
    t.data.show('AUSDT_PERP', [FH]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('funding-trend').resolve([]);
    await t.flush();
    await t.advance(Date.UTC(2026, 10, 16, 12, 4, 2) - 1 - t.now());
    expect(t.calls).toHaveLength(1);
    await t.advance(1);
    expect(t.calls).toHaveLength(2);
  });

  it('a 503 on a ratio says why and retries after retryInMs', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.calls[0]!.reject(new ApiError('limit', 503, 8000));
    await t.flush();
    expect(t.feeds.at(-1)!.reasons).toEqual({ 'ratio:longShort:5m': 'waiting for Binance limit' });
    await t.advance(7999);
    expect(t.calls).toHaveLength(1);
    await t.advance(1);
    expect(t.calls).toHaveLength(2);
  });

  it('asks for the 1h series only 2 s after the coin was shown, both at once', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5, LS1H, TT5, TT1H]);
    await t.advance(RATIO_1H_DELAY_MS - 1);
    expect(t.calls.filter((c) => c.path.includes('period=1h'))).toHaveLength(0);
    await t.advance(1);
    expect(t.calls.filter((c) => c.path.includes('period=1h')).map((c) => c.path)).toEqual([
      '/api/v1/ratio?symbol=AUSDT_PERP&kind=longShort&period=1h',
      '/api/v1/ratio?symbol=AUSDT_PERP&kind=topTraders&period=1h',
    ]);
  });

  it('never asks for the 1h series of a coin left within 2 s', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5, LS1H]);
    await t.advance(1900);
    t.data.show('BUSDT_PERP', [LS5, LS1H]);
    await t.advance(5000);
    expect(t.calls.filter((c) => c.path.includes('AUSDT_PERP') && c.path.includes('period=1h'))).toHaveLength(0);
    expect(t.calls.filter((c) => c.path.includes('BUSDT_PERP') && c.path.includes('period=1h'))).toHaveLength(1);
  });

  it('is ready without the 1h series, and adds them when they arrive', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5, LS1H]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('period=5m').resolve(points);
    await t.flush();
    expect(t.feeds.at(-1)).toMatchObject({ symbolId: 'AUSDT_PERP', stale: false, ratios: { 'longShort:5m': points } });
    expect(t.feeds.at(-1)!.ratios).not.toHaveProperty('longShort:1h');
    await t.advance(RATIO_1H_DELAY_MS);
    t.call('period=1h').resolve(points);
    await t.flush();
    expect(t.feeds.at(-1)!.ratios).toEqual({ 'longShort:5m': points, 'longShort:1h': points });
  });

  it('drops the data of a removed ratio need', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5, EX5]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    t.call('kind=longShort').resolve(points);
    t.call('kind=exposure').resolve(points);
    await t.flush();
    t.data.show('AUSDT_PERP', [EX5]);
    expect(t.feeds.at(-1)!.ratios).toEqual({ 'exposure:5m': points });
  });

  it('never shows a ratio reply for the coin just left, and leaves no timer for it', async () => {
    const t = setup();
    t.data.show('AUSDT_PERP', [LS5, FH]);
    await t.advance(CHECKLIST_START_DELAY_MS);
    const late = t.call('kind=longShort');
    t.data.show('BUSDT_PERP', [LS5, FH]);
    expect(late.signal.aborted).toBe(true);
    late.resolve([{ t: 9, long: 0.9, short: 0.1 }]);
    await t.flush();
    for (const feed of t.feeds) expect(JSON.stringify(feed.ratios ?? {})).not.toContain('0.9');
    await t.advance(CHECKLIST_START_DELAY_MS);
    await t.advance(10 * 60_000);
    expect(t.calls.filter((c) => c.path.includes('AUSDT_PERP'))).toHaveLength(2);
  });
});
