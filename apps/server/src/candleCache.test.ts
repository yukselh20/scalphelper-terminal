import type { Candle, OiPeriod, TimeframeId } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lane } from './budget';
import { CandleCache, OiLimitError, type Pair } from './candleCache';
import type { KlineUpdate } from './feeds';

const T0 = 1_794_441_600_000; // a 5-minute and 1-hour boundary
const bar = (t: number, c = 1): Candle => ({ t, o: 1, h: 2, l: 0.5, c, v: 10 });
/** `count` one-minute bars ending at T0. */
const bars = (count: number, step = 60) => Array.from({ length: count }, (_, i) => bar(T0 / 1000 - (count - 1 - i) * step));
const pair = (symbol: string, interval: TimeframeId = '1m'): Pair => ({ symbol, interval });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function setup(options: { maxLive?: number; hardCap?: number } = {}) {
  const state = {
    candleCalls: [] as [string, TimeframeId, number, Lane][],
    /** [id, period, lane], plus endTime for an older page. */
    oiCalls: [] as (string | number)[][],
    streams: [] as string[],
    klineCb: (_: KlineUpdate) => {},
    reconnectCb: () => {},
    /** When set, the next candle fetch waits on it. */
    gate: null as ReturnType<typeof deferred<Candle[]>> | null,
    failCandles: false,
    /** Seconds between the fake candles. */
    candleStep: 60,
    /** When set, OI history comes from here (pages like Binance's) instead of `oiPoints`. */
    oiPage: null as ((endTimeMs: number | undefined) => { tMs: number; oi: number }[]) | null,
    /** When set, the next OI-history fetch waits on it. */
    oiGate: null as ReturnType<typeof deferred<{ tMs: number; oi: number }[]>> | null,
    oiRoom: { active: true, preload: true } as Record<string, boolean>,
    oiPoints: [{ tMs: T0 - 300_000, oi: 100 }, { tMs: T0, oi: 110 }],
  };
  const cache = new CandleCache({
    fetchCandles: async (id, tf, limit, lane) => {
      state.candleCalls.push([id, tf, limit, lane]);
      if (state.failCandles) throw new Error('binance down');
      if (state.gate) {
        const gate = state.gate;
        state.gate = null;
        return gate.promise;
      }
      return bars(limit, state.candleStep);
    },
    fetchOiHist: async (id, period, lane, endTimeMs) => {
      state.oiCalls.push(endTimeMs === undefined ? [id, period, lane] : [id, period, lane, endTimeMs]);
      if (state.oiGate) {
        const gate = state.oiGate;
        state.oiGate = null;
        return gate.promise;
      }
      return state.oiPage ? state.oiPage(endTimeMs) : state.oiPoints;
    },
    oiHistRoom: (lane) => ({ ok: state.oiRoom[lane] ?? true, retryInMs: 42_000 }),
    stream: {
      setKlineStreams: (s) => (state.streams = [...s].sort()),
      onKline: (cb) => (state.klineCb = cb),
      onReconnect: (cb) => (state.reconnectCb = cb),
    },
    ...options,
  });
  const live = (symbolId: string, interval: TimeframeId, b: Candle) => state.klineCb({ symbolId, interval, bar: b, closed: false });
  return { cache, state, live };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('CandleCache: candles', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 20_000);
  });
  afterEach(() => vi.useRealTimers());

  it('fetches on a miss and serves the next request from memory', async () => {
    const { cache, state } = setup();
    const first = await cache.candles('BTCUSDT_PERP', '1m', 499, 'active');
    expect(first.cache).toBe('miss');
    expect(first.data).toHaveLength(499);
    const second = await cache.candles('BTCUSDT_PERP', '1m', 499, 'active');
    expect(second.cache).toBe('hit');
    expect(second.upstreamMs).toBe(0);
    expect(second.data).toEqual(first.data);
    expect(state.candleCalls).toEqual([['BTCUSDT_PERP', '1m', 499, 'active']]);
  });

  it('hands out copies, so a caller cannot change the cache', async () => {
    const { cache } = setup();
    const first = await cache.candles('BTCUSDT_PERP', '1m', 10, 'active');
    first.data.length = 0;
    expect((await cache.candles('BTCUSDT_PERP', '1m', 10, 'active')).data).toHaveLength(10);
  });

  it('shares one fetch between requests that arrive together', async () => {
    const { cache, state } = setup();
    const [a, b] = await Promise.all([cache.candles('BTCUSDT_PERP', '1m', 499, 'active'), cache.candles('BTCUSDT_PERP', '1m', 499, 'active')]);
    expect(state.candleCalls).toHaveLength(1);
    expect([a.cache, b.cache]).toEqual(['miss', 'miss']);
  });

  it('subscribes to the stream before the history request, and merges bars that arrive meanwhile', async () => {
    const { cache, state, live } = setup();
    state.gate = deferred<Candle[]>();
    const gate = state.gate;
    const pending = cache.candles('BTCUSDT_PERP', '1m', 4, 'active');
    expect(state.streams).toEqual(['btcusdt@kline_1m']);
    const t = T0 / 1000;
    live('BTCUSDT_PERP', '1m', bar(t, 7)); // newer state of the last REST bar
    live('BTCUSDT_PERP', '1m', bar(t + 60, 8)); // a bar the REST answer does not have
    live('BTCUSDT_PERP', '1m', bar(t + 60, 9));
    gate.resolve([bar(t - 120), bar(t - 60), bar(t, 1)]);
    expect((await pending).data).toEqual([bar(t - 120), bar(t - 60), bar(t, 7), bar(t + 60, 9)]);
  });

  it('keeps a live entry exact from the stream', async () => {
    const { cache, live } = setup();
    await cache.candles('BTCUSDT_PERP', '1m', 3, 'active');
    const t = T0 / 1000;
    live('BTCUSDT_PERP', '1m', bar(t, 5));
    live('BTCUSDT_PERP', '1m', bar(t + 60, 6));
    live('BTCUSDT_PERP', '5m', bar(t + 60, 99)); // another timeframe: not ours
    live('BTCUSDT_PERP', '1m', bar(t - 600, 99)); // older than the last bar: ignored
    const out = await cache.candles('BTCUSDT_PERP', '1m', 3, 'active');
    expect(out.cache).toBe('hit');
    expect(out.data.map((b) => [b.t, b.c])).toEqual([[t - 60, 1], [t, 5], [t + 60, 6]]);
  });

  it('serves fewer bars from the tail and fetches a longer history when asked for more', async () => {
    const { cache, state } = setup();
    await cache.candles('BTCUSDT_PERP', '1m', 499, 'active');
    const short = await cache.candles('BTCUSDT_PERP', '1m', 100, 'active');
    expect(short.cache).toBe('hit');
    expect(short.data).toHaveLength(100);
    expect(short.data.at(-1)!.t).toBe(T0 / 1000);
    const deep = await cache.candles('BTCUSDT_PERP', '1m', 1000, 'preload');
    expect(deep.cache).toBe('miss');
    expect(deep.data).toHaveLength(1000);
    expect(state.candleCalls.at(-1)).toEqual(['BTCUSDT_PERP', '1m', 1000, 'preload']);
    expect((await cache.candles('BTCUSDT_PERP', '1m', 1000, 'active')).cache).toBe('hit');
  });

  it('remembers that a young coin has fewer bars than were asked for', async () => {
    const { cache, state } = setup();
    state.gate = deferred<Candle[]>();
    state.gate.resolve(bars(12));
    expect((await cache.candles('NEWUSDT_PERP', '1m', 499, 'active')).data).toHaveLength(12);
    expect((await cache.candles('NEWUSDT_PERP', '1m', 499, 'active')).cache).toBe('hit');
  });

  it('caches nothing when the fetch fails, and drops the stream again', async () => {
    const { cache, state } = setup();
    state.failCandles = true;
    await expect(cache.candles('BTCUSDT_PERP', '1m', 499, 'active')).rejects.toThrow('binance down');
    expect(state.streams).toEqual([]);
    expect(cache.liveCount()).toBe(0);
    state.failCandles = false;
    expect((await cache.candles('BTCUSDT_PERP', '1m', 499, 'active')).cache).toBe('miss');
  });

  it('drops the least recently used unpinned entry beyond the live limit', async () => {
    const { cache, state } = setup({ maxLive: 2 });
    await cache.candles('AUSDT_PERP', '1m', 10, 'active');
    vi.advanceTimersByTime(10);
    await cache.candles('BUSDT_PERP', '1m', 10, 'active');
    vi.advanceTimersByTime(10);
    await cache.candles('AUSDT_PERP', '1m', 10, 'active'); // A is now the most recent
    vi.advanceTimersByTime(10);
    await cache.candles('CUSDT_PERP', '1m', 10, 'active');
    expect(state.streams).toEqual(['ausdt@kline_1m', 'cusdt@kline_1m']);
    expect((await cache.candles('AUSDT_PERP', '1m', 10, 'active')).cache).toBe('hit');
    expect((await cache.candles('BUSDT_PERP', '1m', 10, 'active')).cache).toBe('miss');
  });

  it('never drops a pinned entry: pinned pairs may pass the live limit', async () => {
    const { cache, state } = setup({ maxLive: 2 });
    cache.setPinned([pair('AUSDT_PERP'), pair('BUSDT_PERP')], [pair('CUSDT_PERP')]);
    await flush();
    await cache.candles('DUSDT_PERP', '1m', 10, 'active');
    expect(state.streams).toEqual(['ausdt@kline_1m', 'busdt@kline_1m', 'cusdt@kline_1m']);
    expect(cache.liveCount()).toBe(3);
    // Unpinned again: the cache shrinks back to the limit, oldest first.
    cache.setPinned([pair('AUSDT_PERP')], []);
    expect(cache.liveCount()).toBe(2);
    expect(state.streams).toContain('ausdt@kline_1m');
  });

  it('refuses preload pairs from the end beyond the hard cap, and never chart pairs', async () => {
    const { cache, state } = setup({ maxLive: 2, hardCap: 4 });
    const charts = [pair('AUSDT_PERP'), pair('BUSDT_PERP'), pair('CUSDT_PERP')];
    cache.setPinned(charts, [pair('P1USDT_PERP'), pair('P2USDT_PERP'), pair('P3USDT_PERP')]);
    await flush();
    expect(state.streams).toEqual(['ausdt@kline_1m', 'busdt@kline_1m', 'cusdt@kline_1m', 'p1usdt@kline_1m']);
    cache.setPinned([...charts, pair('DUSDT_PERP'), pair('EUSDT_PERP')], [pair('P1USDT_PERP')]);
    await flush();
    expect(state.streams).toEqual(['ausdt@kline_1m', 'busdt@kline_1m', 'cusdt@kline_1m', 'dusdt@kline_1m', 'eusdt@kline_1m']);
  });

  it('extra pins are kept live: they survive setPinned([], []) and eviction', async () => {
    const { cache, state } = setup({ maxLive: 2 });
    cache.setExtraPins('setup', [pair('AUSDT_PERP', '4h'), pair('BUSDT_PERP', '4h')]);
    cache.setExtraPins('tabs', [pair('CUSDT_PERP', '4h')]);
    cache.setPinned([pair('DUSDT_PERP')], []);
    cache.setPinned([], []);
    await cache.candles('EUSDT_PERP', '1m', 10, 'active');
    await cache.candles('FUSDT_PERP', '1m', 10, 'active');
    expect(state.streams).toEqual(expect.arrayContaining(['ausdt@kline_4h', 'busdt@kline_4h', 'cusdt@kline_4h']));
    // Extra pins are not fetched by the cache: their owner reads them.
    expect(state.candleCalls.map((c) => c[0])).toEqual(['EUSDT_PERP', 'FUSDT_PERP']);
  });

  it('setExtraPins(owner, []) removes only the pins of that owner', async () => {
    const { cache, state } = setup({ maxLive: 1 });
    cache.setExtraPins('setup', [pair('AUSDT_PERP', '4h')]);
    cache.setExtraPins('tabs', [pair('CUSDT_PERP', '4h')]);
    cache.setExtraPins('setup', []);
    expect(state.streams).toEqual(['cusdt@kline_4h']);
    // Unpinned, C is an ordinary entry again: the next read evicts it.
    cache.setExtraPins('tabs', []);
    await cache.candles('DUSDT_PERP', '1m', 10, 'active');
    expect(state.streams).toEqual(['dusdt@kline_1m']);
  });

  it('extra pins count after window pairs against the hard cap, and before preload pairs', async () => {
    const { cache, state } = setup({ maxLive: 1, hardCap: 3 });
    cache.setExtraPins('setup', [pair('X1USDT_PERP', '4h'), pair('X2USDT_PERP', '4h')]);
    cache.setPinned([pair('AUSDT_PERP'), pair('BUSDT_PERP')], [pair('PUSDT_PERP')]);
    await flush();
    expect(state.streams).toEqual(['ausdt@kline_1m', 'busdt@kline_1m', 'x1usdt@kline_4h']);
    cache.setPinned([pair('AUSDT_PERP')], [pair('PUSDT_PERP')]);
    await flush();
    expect(state.streams).toEqual(['ausdt@kline_1m', 'x1usdt@kline_4h', 'x2usdt@kline_4h']);
  });

  it('warms a preload pair once, at the preload lane, with candles and OI history', async () => {
    const { cache, state } = setup();
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    expect(state.candleCalls).toEqual([['ETHUSDT_PERP', '5m', 499, 'preload']]);
    expect(state.oiCalls).toEqual([['ETHUSDT_PERP', '5m', 'preload']]);
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    expect(state.candleCalls).toHaveLength(1);
    expect(state.oiCalls).toHaveLength(1);
    expect((await cache.candles('ETHUSDT_PERP', '5m', 499, 'active')).cache).toBe('hit');
    expect((await cache.oiHistory('ETHUSDT_PERP', '5m', 'active')).cache).toBe('hit');
  });

  it('warms candles only when the preload lane has no OI-history room', async () => {
    const { cache, state } = setup();
    state.oiRoom.preload = false;
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    expect(state.candleCalls).toHaveLength(1);
    expect(state.oiCalls).toEqual([]);
  });

  it('does not fetch for chart pairs by itself: the client asks, and the answer says whether it was cached', async () => {
    const { cache, state } = setup();
    cache.setPinned([pair('BTCUSDT_PERP')], []);
    await flush();
    expect(state.streams).toEqual(['btcusdt@kline_1m']);
    expect(state.candleCalls).toEqual([]);
    expect((await cache.candles('BTCUSDT_PERP', '1m', 499, 'active')).cache).toBe('miss');
  });

  it('keeps a failed warm-up quiet and retries on the next read', async () => {
    const { cache, state } = setup();
    state.failCandles = true;
    cache.setPinned([], [pair('ETHUSDT_PERP')]);
    await flush();
    state.failCandles = false;
    expect((await cache.candles('ETHUSDT_PERP', '1m', 499, 'active')).cache).toBe('miss');
  });

  it('refills after a stream reconnect: pinned entries in the background, others on the next read', async () => {
    const { cache, state } = setup();
    cache.setPinned([pair('AUSDT_PERP')], []);
    await cache.candles('AUSDT_PERP', '1m', 499, 'active');
    await cache.candles('BUSDT_PERP', '1m', 499, 'active');
    state.candleCalls.length = 0;
    state.reconnectCb();
    await flush();
    expect(state.candleCalls).toEqual([['AUSDT_PERP', '1m', 499, 'preload']]);
    expect((await cache.candles('AUSDT_PERP', '1m', 499, 'active')).cache).toBe('hit');
    expect((await cache.candles('BUSDT_PERP', '1m', 499, 'active')).cache).toBe('miss');
  });
});

describe('CandleCache: the active coin does not wait behind background work', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 20_000);
  });
  afterEach(() => vi.useRealTimers());

  it('fetches in the active lane when the same pair is still waiting in the preload lane', async () => {
    const { cache, state } = setup();
    state.gate = deferred<Candle[]>(); // the warm-up is stuck behind the preload ceiling
    const stuck = state.gate;
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    expect(state.candleCalls).toEqual([['ETHUSDT_PERP', '5m', 499, 'preload']]);
    const out = await cache.candles('ETHUSDT_PERP', '5m', 499, 'active');
    expect(state.candleCalls).toEqual([['ETHUSDT_PERP', '5m', 499, 'preload'], ['ETHUSDT_PERP', '5m', 499, 'active']]);
    expect(out.data).toHaveLength(499);
    // The warm-up answering later changes nothing and fetches nothing more.
    stuck.resolve(bars(499));
    await flush();
    expect((await cache.candles('ETHUSDT_PERP', '5m', 499, 'active')).cache).toBe('hit');
    expect(state.candleCalls).toHaveLength(2);
  });

  it('a second active request joins the active one, not a third fetch', async () => {
    const { cache, state } = setup();
    state.gate = deferred<Candle[]>();
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    await Promise.all([cache.candles('ETHUSDT_PERP', '5m', 499, 'active'), cache.candles('ETHUSDT_PERP', '5m', 499, 'active')]);
    expect(state.candleCalls.map((c) => c[3])).toEqual(['preload', 'active']);
  });

  it('a background request joins an active load instead of fetching again', async () => {
    const { cache, state } = setup();
    state.gate = deferred<Candle[]>();
    const gate = state.gate;
    const active = cache.candles('ETHUSDT_PERP', '5m', 499, 'active');
    await flush();
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    gate.resolve(bars(499));
    await active;
    expect(state.candleCalls).toEqual([['ETHUSDT_PERP', '5m', 499, 'active']]);
  });

  it('does not wait for a background refill after a stream reconnect either', async () => {
    const { cache, state } = setup();
    cache.setPinned([pair('AUSDT_PERP')], []);
    await cache.candles('AUSDT_PERP', '1m', 499, 'active');
    state.candleCalls.length = 0;
    state.gate = deferred<Candle[]>();
    state.reconnectCb();
    await flush();
    const out = await cache.candles('AUSDT_PERP', '1m', 499, 'active');
    expect(state.candleCalls.map((c) => c[3])).toEqual(['preload', 'active']);
    expect(out.data).toHaveLength(499);
  });

  it('fetches OI history in the active lane when the warm-up of it is still waiting', async () => {
    const { cache, state } = setup();
    state.oiGate = deferred<{ tMs: number; oi: number }[]>();
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    expect(state.oiCalls).toEqual([['ETHUSDT_PERP', '5m', 'preload']]);
    const out = await cache.oiHistory('ETHUSDT_PERP', '5m', 'active');
    expect(state.oiCalls).toEqual([['ETHUSDT_PERP', '5m', 'preload'], ['ETHUSDT_PERP', '5m', 'active']]);
    expect(out.data.length).toBeGreaterThan(0);
  });

  it('joins the waiting warm-up of OI history when the active lane has no room itself', async () => {
    const { cache, state } = setup();
    state.oiGate = deferred<{ tMs: number; oi: number }[]>();
    const gate = state.oiGate;
    cache.setPinned([], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    state.oiRoom.active = false;
    const pending = cache.oiHistory('ETHUSDT_PERP', '5m', 'active');
    await flush();
    gate.resolve(state.oiPoints);
    expect((await pending).data.length).toBeGreaterThan(0);
    expect(state.oiCalls).toHaveLength(1);
  });
});

describe('CandleCache: OI history', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 20_000);
  });
  afterEach(() => vi.useRealTimers());

  it('forward-fills cached points onto the candle times', async () => {
    const { cache } = setup();
    await cache.candles('BTCUSDT_PERP', '1m', 3, 'active');
    const out = await cache.oiHistory('BTCUSDT_PERP', '1m', 'active');
    expect(out.cache).toBe('miss');
    const t = T0 / 1000;
    // Each candle gets the newest point known at its close.
    expect(out.data).toEqual([{ t: t - 120, oi: 100 }, { t: t - 60, oi: 110 }, { t, oi: 110 }]);
  });

  it('raw: gives each bar only the point at its own close, without carrying a value forward', async () => {
    const { cache, state } = setup();
    state.candleStep = 300;
    await cache.candles('BTCUSDT_PERP', '5m', 3, 'active');
    const out = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', { raw: true });
    const t = T0 / 1000;
    // Bar t-600 closes at T0-300 s, bar t-300 at T0; the forming bar t has no point yet.
    expect(out.data).toEqual([{ t: t - 600, oi: 100 }, { t: t - 300, oi: 110 }]);
  });

  it('raw: a fresh series without the point of the bar that just closed is stale and is refreshed', async () => {
    const { cache, state } = setup();
    state.candleStep = 300;
    state.oiPoints = [{ tMs: T0 - 300_000, oi: 100 }]; // Binance has not published T0's point yet
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', { raw: true });
    state.oiPoints = [{ tMs: T0 - 300_000, oi: 100 }, { tMs: T0, oi: 110 }];
    vi.setSystemTime(T0 + 30_000);
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'preload', { raw: true })).cache).toBe('stale');
    await flush();
    expect(state.oiCalls).toHaveLength(2);
    const out = await cache.oiHistory('BTCUSDT_PERP', '5m', 'preload', { raw: true });
    expect(out.data.at(-1)).toEqual({ t: T0 / 1000 - 300, oi: 110 });
  });

  it('loads the candles itself when they are not cached yet', async () => {
    const { cache, state } = setup();
    const out = await cache.oiHistory('BTCUSDT_PERP', '1h', 'active');
    expect(state.candleCalls).toEqual([['BTCUSDT_PERP', '1h', 499, 'active']]);
    expect(out.data.length).toBeGreaterThan(0);
  });

  it('shares one series between 1m and 5m panes', async () => {
    const { cache, state } = setup();
    await cache.oiHistory('BTCUSDT_PERP', '1m', 'active');
    await cache.candles('BTCUSDT_PERP', '5m', 499, 'active');
    const second = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    expect(second.cache).toBe('hit');
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '5m', 'active']]);
  });

  it('serves a series that passed a period boundary as stale, at once, and refreshes it once', async () => {
    const { cache, state } = setup();
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    vi.setSystemTime(T0 + 301_000);
    state.oiPoints = [...state.oiPoints, { tMs: T0 + 300_000, oi: 120 }];
    const [a, b] = await Promise.all([cache.oiHistory('BTCUSDT_PERP', '5m', 'active'), cache.oiHistory('BTCUSDT_PERP', '5m', 'active')]);
    expect([a.cache, b.cache]).toEqual(['stale', 'stale']);
    expect(a.data.at(-1)).toEqual({ t: T0 / 1000, oi: 110 }); // the old series, served at once
    await flush();
    expect(state.oiCalls).toHaveLength(2);
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active')).cache).toBe('hit');
  });

  it('refreshes stale series of chart pairs on its timer, and leaves preload pairs alone', async () => {
    const { cache, state } = setup();
    cache.setPinned([pair('BTCUSDT_PERP', '5m')], [pair('ETHUSDT_PERP', '5m')]);
    await flush();
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    state.oiCalls.length = 0;
    vi.setSystemTime(T0 + 301_000);
    await cache.refreshCharts();
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '5m', 'active']]);
  });

  it('refreshes the series of a chart that only reference panels show in the reference lane', async () => {
    const { cache, state } = setup();
    cache.setPinned([pair('BTCUSDT_PERP', '5m'), pair('ETHUSDT_PERP', '5m')], [], ['ETHUSDT_PERP']);
    await flush();
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    await cache.oiHistory('ETHUSDT_PERP', '5m', 'reference');
    state.oiCalls.length = 0;
    vi.setSystemTime(T0 + 301_000);
    await cache.refreshCharts();
    expect(state.oiCalls.sort()).toEqual([
      ['BTCUSDT_PERP', '5m', 'active'],
      ['ETHUSDT_PERP', '5m', 'reference'],
    ]);
  });

  it('answers with OiLimitError when nothing is cached and the lane has no room', async () => {
    const { cache, state } = setup();
    await cache.candles('BTCUSDT_PERP', '1m', 3, 'active');
    state.oiRoom.active = false;
    const err = await cache.oiHistory('BTCUSDT_PERP', '1m', 'active').catch((e) => e);
    expect(err).toBeInstanceOf(OiLimitError);
    expect(err.retryInMs).toBe(42_000);
    expect(state.oiCalls).toEqual([]);
  });

  it('still serves a stale series when the lane has no room, without refreshing', async () => {
    const { cache, state } = setup();
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    vi.setSystemTime(T0 + 301_000);
    state.oiRoom.active = false;
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active')).cache).toBe('stale');
    await flush();
    expect(state.oiCalls).toHaveLength(1);
  });

  it('forgets the series of a symbol whose last entry was dropped', async () => {
    const { cache, state } = setup({ maxLive: 1 });
    await cache.oiHistory('AUSDT_PERP', '1m', 'active');
    vi.advanceTimersByTime(10);
    await cache.candles('BUSDT_PERP', '1m', 10, 'active');
    await cache.oiHistory('AUSDT_PERP', '1m', 'active');
    expect(state.oiCalls).toHaveLength(2);
  });
});

describe('CandleCache: OI history older than one page', () => {
  const FIVE_MIN = 300_000;
  /** Binance-like pages of 5m points: the newest `limit` at or before `endTimeMs`, none older than `firstMs`. */
  const pages = (firstMs = -Infinity, limit = 500) => (endTimeMs: number | undefined) => {
    const last = Math.floor((endTimeMs ?? T0) / FIVE_MIN) * FIVE_MIN;
    const out: { tMs: number; oi: number }[] = [];
    for (let t = last; out.length < limit && t >= firstMs; t -= FIVE_MIN) out.unshift({ tMs: t, oi: t / FIVE_MIN });
    return out;
  };

  /** The read that follows a deepening: it waits for the older pages. */
  const DEEP = { afterDeepen: true };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 20_000);
  });
  afterEach(() => vi.useRealTimers());

  function deepened(bars = 1000) {
    const env = setup();
    env.state.candleStep = 300;
    env.state.oiPage = pages();
    return { ...env, load: () => env.cache.candles('BTCUSDT_PERP', '5m', bars, 'active') };
  }

  it('a read before any deepening answers at once and fetches the older page in the background', async () => {
    // A cached switch to a coin another pane deepened earlier: the switch must not wait for it.
    const { cache, state, load } = deepened();
    await load();
    const newest = pages();
    let olderGate: ((v: { tMs: number; oi: number }[]) => void) | null = null;
    state.oiPage = (end) => (end === undefined ? newest(end) : (new Promise((r) => (olderGate = r)) as any));
    const first = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    expect(first.data).toHaveLength(501);
    expect(state.oiCalls.map((c) => c[2])).toEqual(['active', 'backfill']);
    olderGate!(newest(T0 - 499 * FIVE_MIN - 1));
    await flush();
    const second = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active');
    expect(second.data).toHaveLength(1000);
    expect(second.cache).toBe('hit');
    expect(state.oiCalls).toHaveLength(2);
  });

  it('fetches an older page on the backfill lane, so a deepened 5m pane is covered to its first bar', async () => {
    const { cache, state, load } = deepened();
    await load();
    const out = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP);
    expect(state.oiCalls).toEqual([
      ['BTCUSDT_PERP', '5m', 'active'],
      ['BTCUSDT_PERP', '5m', 'backfill', T0 - 499 * FIVE_MIN - 1],
    ]);
    expect(out.data).toHaveLength(1000);
    expect(out.data[0]!.t).toBe(T0 / 1000 - 999 * 300);
    // Each closed bar has the point taken at its close, on both sides of the page boundary.
    for (const p of out.data.slice(0, -1)) expect(p.oi).toBe((p.t * 1000 + FIVE_MIN) / FIVE_MIN);
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(1000);
    expect(state.oiCalls).toHaveLength(2);
  });

  it('needs no older page while one page covers the bars (a first load)', async () => {
    const { cache, state } = deepened();
    await cache.candles('BTCUSDT_PERP', '5m', 499, 'active');
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(499);
    expect(state.oiCalls).toHaveLength(1);
  });

  it('pages back until a 1,500-bar pane is covered', async () => {
    const { cache, state, load } = deepened(1500);
    await load();
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(1500);
    expect(state.oiCalls.map((c) => c[2])).toEqual(['active', 'backfill', 'backfill']);
  });

  it('shares one older-page request between reads that arrive together', async () => {
    const { cache, state, load } = deepened();
    await load();
    const [a, b] = await Promise.all([cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP), cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)]);
    expect([a.data.length, b.data.length]).toEqual([1000, 1000]);
    expect(state.oiCalls).toHaveLength(2);
  });

  it('serves the newer half when the backfill lane has no room, and fetches the older page on a later read', async () => {
    const { cache, state, load } = deepened();
    await load();
    state.oiRoom.backfill = false;
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(501);
    expect(state.oiCalls).toHaveLength(1);
    state.oiRoom.backfill = true;
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(1000);
    expect(state.oiCalls.at(-1)?.[2]).toBe('backfill');
  });

  it('serves the newer half when the older page fails', async () => {
    const { cache, state, load } = deepened();
    await load();
    const newest = pages();
    state.oiPage = (end) => {
      if (end !== undefined) throw new Error('binance down');
      return newest(end);
    };
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(501);
  });

  it('keeps the older points when the newest page is refreshed', async () => {
    const { cache, state, load } = deepened();
    await load();
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP);
    vi.setSystemTime(T0 + FIVE_MIN + 1000);
    state.oiPage = (end) => pages()(end ?? T0 + FIVE_MIN);
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).cache).toBe('stale');
    await flush();
    const out = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP);
    expect(out.cache).toBe('hit');
    expect(out.data).toHaveLength(1000);
    expect(state.oiCalls.map((c) => c[2])).toEqual(['active', 'backfill', 'active']);
  });

  it('stops paging where Binance has no older history', async () => {
    const { cache, state, load } = deepened();
    await load();
    state.oiPage = pages(T0 - 700 * FIVE_MIN); // 701 points in all
    const out = await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP);
    expect(out.data).toHaveLength(702);
    await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP);
    expect(state.oiCalls).toHaveLength(2);
  });

  it('asks for no older page when the newest page was already short', async () => {
    const { cache, state, load } = deepened();
    await load();
    state.oiPage = pages(T0 - 99 * FIVE_MIN);
    expect((await cache.oiHistory('BTCUSDT_PERP', '5m', 'active', DEEP)).data).toHaveLength(101);
    expect(state.oiCalls).toHaveLength(1);
  });
});
