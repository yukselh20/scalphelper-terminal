import type { RatioPoint } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import type { Lane, RunOptions } from './budget';
import { OiLimitError } from './candleCache';
import { RatioService, parseRatio } from './ratios';
import { fixture } from './testFixtures';

describe('parseRatio', () => {
  it('reads the long/short account ratio', () => {
    const raw = fixture<any[]>('ratio.longShort.BTCUSDT.5m.json');
    const points = parseRatio('longShort', raw);
    expect(points).toHaveLength(raw.length);
    expect(points[0]!.t).toBe(Number(raw[0].timestamp));
    for (const p of points) expect(p.long + p.short).toBeCloseTo(1, 3);
  });

  it('reads the hourly long/short series', () => {
    const raw = fixture<any[]>('ratio.longShort.BTCUSDT.1h.json');
    const points = parseRatio('longShort', raw);
    expect(points).toHaveLength(168);
    expect(points[0]!.t).toBe(Number(raw[0].timestamp));
  });

  it('reads the top-trader position ratio', () => {
    const raw = fixture<any[]>('ratio.topTraders.BTCUSDT.5m.json');
    const points = parseRatio('topTraders', raw);
    expect(points).toHaveLength(raw.length);
    expect(points[0]!.t).toBe(Number(raw[0].timestamp));
    for (const p of points) expect(p.long + p.short).toBeCloseTo(1, 3);
  });

  it('reads taker volume as long-side and short-side', () => {
    const raw = fixture<any[]>('ratio.exposure.BTCUSDT.5m.json');
    const points = parseRatio('exposure', raw);
    expect(points).toHaveLength(raw.length);
    expect(points[0]).toEqual({ t: Number(raw[0].timestamp), long: Number(raw[0].buyVol), short: Number(raw[0].sellVol) });
  });

  it('sorts by time and drops rows that are not numbers', () => {
    const raw = [
      { longAccount: '0.6', shortAccount: '0.4', timestamp: 2000 },
      { longAccount: 'x', shortAccount: '0.4', timestamp: 3000 },
      { longAccount: '0.5', shortAccount: '0.5', timestamp: 1000 },
    ];
    expect(parseRatio('longShort', raw).map((p) => p.t)).toEqual([1000, 2000]);
  });

  it('gives no points for an empty or an error answer', () => {
    expect(parseRatio('longShort', [])).toEqual([]);
    expect(parseRatio('longShort', { code: -1 })).toEqual([]);
  });
});

const HOUR = 3_600_000;
const MIN = 60_000;
/** 2026-11-17 12:30 UTC. */
const T0 = Date.UTC(2026, 10, 17, 12, 30);

function hourlyRaw(newestT: number, count: number, value = 0.6) {
  return Array.from({ length: count }, (_, i) => ({ longAccount: String(value), shortAccount: String(1 - value), timestamp: newestT - (count - 1 - i) * HOUR }));
}

function setup(options: { room?: boolean } = {}) {
  const state = {
    now: T0,
    room: options.room ?? true,
    calls: [] as { path: string; params: Record<string, string | number>; lane: Lane }[],
    options: [] as (RunOptions | undefined)[],
    fail: false,
    /** When set, `get` waits for this before answering. */
    gate: null as Promise<void> | null,
    /** The value of the newest hourly point in the next answer. */
    hourlyValue: 0.6,
  };
  const service = new RatioService({
    get: async (path, params, lane, options) => {
      state.options.push(options);
      // Like Budget.run: a request no longer wanted when its turn comes is not sent.
      if (options?.wanted && !options.wanted()) throw new Error('Dropped: the request is no longer wanted');
      state.calls.push({ path, params, lane });
      if (state.gate) await state.gate;
      if (state.fail) throw new Error('binance down');
      if (params.period === '1h') {
        const newest = Math.floor(state.now / HOUR) * HOUR;
        const raw = hourlyRaw(newest, Number(params.limit), 0.6);
        raw[raw.length - 1]!.longAccount = String(state.hourlyValue);
        raw[raw.length - 1]!.shortAccount = String(1 - state.hourlyValue);
        return raw;
      }
      const newest = Math.floor(state.now / (5 * MIN)) * 5 * MIN;
      return Array.from({ length: Number(params.limit) }, (_, i) => ({ longAccount: '0.6', shortAccount: '0.4', buyVol: '2', sellVol: '1', timestamp: newest - (Number(params.limit) - 1 - i) * 5 * MIN }));
    },
    room: () => ({ ok: state.room, retryInMs: 42_000 }),
    now: () => state.now,
  });
  return { service, state };
}

describe('RatioService, 5m', () => {
  it('asks Binance for 289 points on the right path in the caller’s lane', async () => {
    const { service, state } = setup();
    const result = await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload');
    expect(state.calls).toEqual([{ path: '/futures/data/globalLongShortAccountRatio', params: { symbol: 'BTCUSDT', period: '5m', limit: 289 }, lane: 'preload' }]);
    expect(result.cache).toBe('miss');
    expect(result.data).toHaveLength(289);
    await service.series('BTCUSDT_PERP', 'topTraders', '5m', 'preload');
    await service.series('BTCUSDT_PERP', 'exposure', '5m', 'preload');
    expect(state.calls.map((c) => c.path)).toEqual([
      '/futures/data/globalLongShortAccountRatio',
      '/futures/data/topLongShortPositionRatio',
      '/futures/data/takerlongshortRatio',
    ]);
  });

  it('answers from the cache until 20 s after the next 5-minute boundary', async () => {
    const { service, state } = setup();
    // 12:30:30: the 12:30 point is out.
    state.now = Date.UTC(2026, 10, 17, 12, 30, 30);
    await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload');
    state.now = Date.UTC(2026, 10, 17, 12, 35, 19);
    const again = await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload');
    expect(again.cache).toBe('hit');
    expect(state.calls).toHaveLength(1);
    state.now = Date.UTC(2026, 10, 17, 12, 35, 21);
    expect((await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload')).cache).toBe('miss');
    expect(state.calls).toHaveLength(2);
    expect(state.calls[1]!.params.limit).toBe(289);
  });

  it('asks again 20 s after the boundary when fetched before the new point was published', async () => {
    const { service, state } = setup();
    state.now = Date.UTC(2026, 10, 17, 12, 35, 10);
    await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload');
    state.now = Date.UTC(2026, 10, 17, 12, 35, 19);
    expect((await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload')).cache).toBe('hit');
    state.now = Date.UTC(2026, 10, 17, 12, 35, 21);
    expect((await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload')).cache).toBe('miss');
    expect(state.calls).toHaveLength(2);
  });

  it('throws OiLimitError with the wait and asks nothing when the lane has no room', async () => {
    const { service, state } = setup({ room: false });
    const error = await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload').catch((e) => e);
    expect(error).toBeInstanceOf(OiLimitError);
    expect(error.retryInMs).toBe(42_000);
    expect(state.calls).toHaveLength(0);
  });

  it('shares one request between concurrent callers', async () => {
    const { service, state } = setup();
    let open!: () => void;
    state.gate = new Promise((r) => (open = r));
    const a = service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload');
    const b = service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload');
    open();
    const [ra, rb] = await Promise.all([a, b]);
    expect(state.calls).toHaveLength(1);
    expect(ra.data).toEqual(rb.data);
  });

  it('does not cache a failed request', async () => {
    const { service, state } = setup();
    state.fail = true;
    await expect(service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload')).rejects.toThrow('binance down');
    state.fail = false;
    expect((await service.series('BTCUSDT_PERP', 'longShort', '5m', 'preload')).cache).toBe('miss');
    expect(state.calls).toHaveLength(2);
  });

  it('passes `wanted` to the request; a dropped request rejects and caches nothing', async () => {
    const { service, state } = setup();
    let wanted = false;
    const options = { wanted: () => wanted };
    await expect(service.series('BTCUSDT_PERP', 'longShort', '5m', 'alerts', options)).rejects.toThrow('no longer wanted');
    expect(state.options[0]).toBe(options);
    expect(state.calls).toHaveLength(0);
    wanted = true;
    const result = await service.series('BTCUSDT_PERP', 'longShort', '5m', 'alerts', options);
    expect(result.cache).toBe('miss');
    expect(state.calls).toEqual([{ path: '/futures/data/globalLongShortAccountRatio', params: { symbol: 'BTCUSDT', period: '5m', limit: 289 }, lane: 'alerts' }]);
  });

  it('keeps 60 coins cached (a full short list and the tabs)', async () => {
    const { service, state } = setup();
    for (let i = 0; i < 60; i++) await service.series(`C${i}USDT_PERP`, 'longShort', '5m', 'preload');
    const before = state.calls.length;
    for (let i = 0; i < 60; i++) expect((await service.series(`C${i}USDT_PERP`, 'longShort', '5m', 'preload')).cache).toBe('hit');
    expect(state.calls.length).toBe(before);
  });

  it('keeps the 100 most recently used coins', async () => {
    const { service, state } = setup();
    for (let i = 0; i < 100; i++) await service.series(`C${i}USDT_PERP`, 'longShort', '5m', 'preload');
    // C0 used again: C1 is now the least recently used.
    await service.series('C0USDT_PERP', 'longShort', '5m', 'preload');
    await service.series('C100USDT_PERP', 'longShort', '5m', 'preload');
    const before = state.calls.length;
    expect((await service.series('C0USDT_PERP', 'longShort', '5m', 'preload')).cache).toBe('hit');
    expect((await service.series('C1USDT_PERP', 'longShort', '5m', 'preload')).cache).toBe('miss');
    expect(state.calls.length).toBe(before + 1);
  });
});

describe('RatioService, 1h top-up', () => {
  const ask = (s: RatioService) => s.series('BTCUSDT_PERP', 'longShort', '1h', 'preload');
  const newestT = (points: RatioPoint[]) => points.at(-1)!.t;

  it('asks 168 points first', async () => {
    const { service, state } = setup();
    const first = await ask(service);
    expect(state.calls[0]!.params).toEqual({ symbol: 'BTCUSDT', period: '1h', limit: 168 });
    expect(first.data).toHaveLength(168);
  });

  it('asks only the missing points after the hour, merged into 168', async () => {
    const { service, state } = setup();
    await ask(service);
    state.now = T0 + 61 * MIN;
    const next = await ask(service);
    expect(state.calls[1]!.params.limit).toBe(2);
    expect(next.data).toHaveLength(168);
    expect(newestT(next.data)).toBe(Date.UTC(2026, 10, 17, 13));
    expect(next.data[0]!.t).toBe(Date.UTC(2026, 10, 17, 13) - 167 * HOUR);
  });

  it('asks for as many hours as have passed, at most 168', async () => {
    const { service, state } = setup();
    await ask(service);
    state.now = T0 + 5 * HOUR;
    await ask(service);
    expect(state.calls[1]!.params.limit).toBe(6);
    state.now = T0 + 5 * HOUR + 9 * 24 * HOUR;
    await ask(service);
    expect(state.calls[2]!.params.limit).toBe(168);
  });

  it('is a cache hit within the hour', async () => {
    const { service, state } = setup();
    await ask(service);
    state.now = Date.UTC(2026, 10, 17, 13, 0, 19);
    expect((await ask(service)).cache).toBe('hit');
    expect(state.calls).toHaveLength(1);
  });

  it('replaces a point that comes back with a new value', async () => {
    const { service, state } = setup();
    await ask(service);
    state.now = T0 + 61 * MIN;
    state.hourlyValue = 0.7;
    // The answer holds 12:00 again (value 0.6) and 13:00 (0.7). Then 13:00 comes back changed.
    await ask(service);
    state.now = T0 + 2 * HOUR + MIN;
    state.hourlyValue = 0.8;
    const later = await ask(service);
    expect(state.calls[2]!.params.limit).toBe(2);
    const at13 = later.data.find((p) => p.t === Date.UTC(2026, 10, 17, 13))!;
    expect(at13.long).toBeCloseTo(0.6);
    expect(later.data.filter((p) => p.t === Date.UTC(2026, 10, 17, 13))).toHaveLength(1);
    expect(later.data.at(-1)!.long).toBeCloseTo(0.8);
  });

  it('returns the held series as stale when a top-up fails, and tries again next time', async () => {
    const { service, state } = setup();
    const first = await ask(service);
    state.now = T0 + 61 * MIN;
    state.fail = true;
    const stale = await ask(service);
    expect(stale.cache).toBe('stale');
    expect(stale.data).toEqual(first.data);
    state.fail = false;
    const fresh = await ask(service);
    expect(fresh.cache).toBe('miss');
    expect(state.calls).toHaveLength(3);
    expect(newestT(fresh.data)).toBe(Date.UTC(2026, 10, 17, 13));
  });

  it('returns the held series as stale when the lane has no room for a top-up', async () => {
    const { service, state } = setup();
    await ask(service);
    state.now = T0 + 61 * MIN;
    state.room = false;
    expect((await ask(service)).cache).toBe('stale');
    expect(state.calls).toHaveLength(1);
  });
});
