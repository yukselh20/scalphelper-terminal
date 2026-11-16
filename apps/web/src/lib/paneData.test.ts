import type { Candle, OiPoint } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { chartFeed } from './chartFeed';
import { createPaneData, type PaneState } from './paneData';

const bar = (t: number, c = 1): Candle => ({ t, o: 1, h: 2, l: 0.5, c, v: 10 });
const bars = (count: number, lastT = 6000) => Array.from({ length: count }, (_, i) => bar(lastT - (count - 1 - i) * 60));

interface Call {
  path: string;
  signal: AbortSignal;
  resolve: (body: unknown, cache?: 'hit' | 'miss' | 'stale' | null) => void;
  reject: (err: Error) => void;
}

function setup(lane?: 'active' | 'reference') {
  const calls: Call[] = [];
  const events: string[] = [];
  const loads: { candles: Candle[]; info: any }[] = [];
  const oiLoads: { points: OiPoint[]; info: any }[] = [];
  const states: PaneState[] = [];
  let throttled = false;
  const data = createPaneData(
    {
      fetch: ((path: string, signal: AbortSignal) =>
        new Promise((res, rej) => {
          calls.push({ path, signal, resolve: (body, cache = 'miss') => res({ body, cache }), reject: rej });
        })) as any,
      feed: chartFeed,
      throttled: () => throttled,
      ...(lane ? { lane } : {}),
    },
    {
      onLoad: (candles, info) => (loads.push({ candles, info }), events.push(`load ${info.symbolId} ${info.tf} ${candles.length}`)),
      onOiHistory: (points, info) => (oiLoads.push({ points, info }), events.push(`oi ${points.length}`)),
      onBar: (b) => events.push(`bar ${b.t} ${b.c}`),
      onOi: (t, oi) => events.push(`liveoi ${t} ${oi}`),
      onState: (state) => states.push(state),
    },
  );
  const state = () => states.at(-1)!;
  const pending = (part: string) => calls.filter((c) => c.path.includes(part) && !c.signal.aborted);
  const flush = () => vi.advanceTimersByTimeAsync(0);
  /** Answers the newest candle request, then the OI request that follows it. */
  const answer = async (candles: Candle[], oi: OiPoint[] = [], cache: 'hit' | 'miss' = 'miss') => {
    calls.filter((c) => c.path.includes('/candles')).at(-1)!.resolve(candles, cache);
    await flush();
    calls.filter((c) => c.path.includes('/oi-history')).at(-1)!.resolve(oi, cache);
    await flush();
  };
  return { data, calls, events, loads, oiLoads, states, state, pending, flush, answer, setThrottled: (v: boolean) => (throttled = v) };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('paneData: loading', () => {
  it('asks for 499 bars, then the OI history, and reports both', async () => {
    const { data, calls, events, state, answer, loads } = setup();
    data.show('BTCUSDT_PERP', '1m');
    expect(calls.map((c) => c.path)).toEqual(['/api/v1/candles?symbol=BTCUSDT_PERP&interval=1m&limit=499']);
    expect(state()).toEqual({ status: 'loading', shown: null });
    await answer(bars(499), [{ t: 6000, oi: 5 }], 'hit');
    expect(calls[1]!.path).toBe('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1m');
    expect(events).toEqual(['load BTCUSDT_PERP 1m 499', 'oi 1']);
    expect(loads[0]!.info).toEqual({ resetView: true, cache: 'hit', symbolId: 'BTCUSDT_PERP', tf: '1m' });
    expect(state()).toEqual({ status: 'ready', shown: { symbolId: 'BTCUSDT_PERP', tf: '1m' } });
  });

  it('does nothing when asked to show what it already shows', async () => {
    const { data, calls, answer } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(10));
    data.show('BTCUSDT_PERP', '1m');
    expect(calls).toHaveLength(2);
  });

  it('keeps the old coin on screen, and live, until the new one has arrived', async () => {
    const { data, events, state, answer } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(10));
    events.length = 0;
    data.show('ETHUSDT_PERP', '1m');
    expect(state()).toEqual({ status: 'loading', shown: { symbolId: 'BTCUSDT_PERP', tf: '1m' } });
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: bar(6000, 7) });
    chartFeed.emit({ type: 'kline', symbol: 'ETHUSDT_PERP', interval: '1m', bar: bar(6000, 9) }); // not shown yet
    expect(events).toEqual(['bar 6000 7']);
    await answer(bars(10));
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: bar(6000, 8) });
    chartFeed.emit({ type: 'kline', symbol: 'ETHUSDT_PERP', interval: '1m', bar: bar(6060, 3) });
    expect(events).toEqual(['bar 6000 7', 'load ETHUSDT_PERP 1m 10', 'oi 0', 'bar 6060 3']);
  });

  it('a step made while a load is in flight cancels it: the late answer and its OI draw nothing', async () => {
    const { data, calls, events, flush, state } = setup();
    data.show('BTCUSDT_PERP', '1m');
    data.show('ETHUSDT_PERP', '1m');
    expect(calls[0]!.signal.aborted).toBe(true);
    calls[0]!.resolve(bars(499)); // the slow answer for BTC arrives after the step
    await flush();
    expect(events).toEqual([]);
    calls[1]!.resolve(bars(5));
    await flush();
    expect(events).toEqual(['load ETHUSDT_PERP 1m 5']);
    expect(state().shown).toEqual({ symbolId: 'ETHUSDT_PERP', tf: '1m' });
    expect(calls.filter((c) => c.path.includes('oi-history')).map((c) => c.path)).toEqual(['/api/v1/oi-history?symbol=ETHUSDT_PERP&interval=1m']);
  });

  it('a late failure of an overtaken load shows no error', async () => {
    const { data, calls, flush, states } = setup();
    data.show('BTCUSDT_PERP', '1m');
    data.show('ETHUSDT_PERP', '1m');
    calls[0]!.reject(new Error('Binance request failed'));
    await flush();
    expect(states.some((s) => s.status === 'error')).toBe(false);
  });

  it('an OI answer for the previous coin is dropped', async () => {
    const { data, calls, events, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    calls[0]!.resolve(bars(5));
    await flush();
    data.show('ETHUSDT_PERP', '1m');
    calls[1]!.resolve([{ t: 6000, oi: 1 }]); // BTC's OI history, late
    await flush();
    expect(events).toEqual(['load BTCUSDT_PERP 1m 5']);
  });

  it('shows the error, keeps the old chart and retries every 3 s', async () => {
    const { data, calls, events, state, answer, flush, pending } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(5));
    data.show('ETHUSDT_PERP', '1m');
    pending('/candles')[0]!.reject(new Error('Binance request failed: timeout'));
    await flush();
    expect(state()).toEqual({ status: 'error', message: 'Binance request failed: timeout', shown: { symbolId: 'BTCUSDT_PERP', tf: '1m' } });
    expect(events).toEqual(['load BTCUSDT_PERP 1m 5', 'oi 0']);
    const before = calls.length;
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toHaveLength(before + 1);
    expect(calls.at(-1)!.path).toContain('symbol=ETHUSDT_PERP');
    await answer(bars(7));
    expect(state().status).toBe('ready');
    expect(events.at(-2)).toBe('load ETHUSDT_PERP 1m 7');
  });

  it('a new step cancels a pending retry', async () => {
    const { data, calls, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    calls[0]!.reject(new Error('down'));
    await flush();
    data.show('ETHUSDT_PERP', '1m');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.map((c) => c.path.match(/symbol=(\w+)/)![1])).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
  });

  it('says it is waiting for the Binance limit when a load is slow and the budget is tight', async () => {
    const { data, state, setThrottled } = setup();
    setThrottled(true);
    data.show('BTCUSDT_PERP', '1m');
    await vi.advanceTimersByTimeAsync(1400);
    expect(state().message).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(state()).toEqual({ status: 'loading', message: 'Waiting for Binance rate limit', shown: null });
  });

  it('says nothing special when a load is slow for another reason', async () => {
    const { data, state } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await vi.advanceTimersByTimeAsync(5000);
    expect(state()).toEqual({ status: 'loading', shown: null });
  });
});

describe('paneData: deepening', () => {
  it('asks for 1,000 bars in the background 2 s after the coin was shown, without resetting the view', async () => {
    const { data, calls, loads, answer, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(1999);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls[2]!.path).toBe('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1m&limit=1000&bg=1');
    calls[2]!.resolve(bars(1000));
    await flush();
    expect(loads[1]!.info.resetView).toBe(false);
    expect(loads[1]!.candles).toHaveLength(1000);
    // Older bars need their OI too; bg=1 lets the backend wait for older OI pages on this read only.
    expect(calls[3]!.path).toBe('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1m&bg=1');
  });

  it('keeps bg=1 when the OI read after a deepening is retried', async () => {
    const { data, calls, answer, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(2000);
    calls[2]!.resolve(bars(1000));
    await flush();
    calls[3]!.reject(new ApiError('Binance request failed', 502));
    await flush();
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls[4]!.path).toBe('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1m&bg=1');
  });

  it('does not deepen a coin the user has already left', async () => {
    const { data, calls, answer } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(1000);
    data.show('ETHUSDT_PERP', '1m');
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls.some((c) => c.path.includes('limit=1000'))).toBe(false);
  });

  it('keeps live bars that are newer than the deep answer', async () => {
    const { data, calls, loads, answer, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(2000);
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: bar(6000, 42) });
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: bar(6060, 43) });
    calls[2]!.resolve(bars(1000)); // snapshot from before those two updates
    await flush();
    const deep = loads[1]!.candles;
    expect(deep).toHaveLength(1001);
    expect(deep.slice(-2).map((b) => [b.t, b.c])).toEqual([[6000, 42], [6060, 43]]);
  });

  it('a failed deepening is silent and leaves the chart as it is', async () => {
    const { data, calls, state, answer, flush, loads } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(2000);
    calls[2]!.reject(new Error('down'));
    await flush();
    expect(state().status).toBe('ready');
    expect(loads).toHaveLength(1);
  });

  it('does not deepen a coin that has no more history', async () => {
    const { data, calls, answer } = setup();
    data.show('NEWUSDT_PERP', '1m');
    await answer(bars(12));
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(2);
  });
});

describe('paneData: reload after a reconnect', () => {
  it('fetches the same pair again at its current depth, without resetting the view', async () => {
    const { data, calls, loads, answer, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(2000);
    calls[2]!.resolve(bars(1000));
    await flush();
    data.reload();
    expect(calls.at(-1)!.path).toBe('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1m&limit=1000');
    await answer(bars(1000));
    expect(loads.at(-1)!.info.resetView).toBe(false);
  });

  it('does nothing before anything was shown', () => {
    const { data, calls } = setup();
    data.reload();
    expect(calls).toEqual([]);
  });
});

describe('paneData: OI history', () => {
  it('fetches a stale answer once more after 1.5 s', async () => {
    const { data, calls, oiLoads, flush } = setup();
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5), 'hit');
    await flush();
    calls[1]!.resolve([{ t: 6000, oi: 1 }], 'stale');
    await flush();
    await vi.advanceTimersByTimeAsync(1500);
    expect(calls[2]!.path).toContain('/oi-history');
    calls[2]!.resolve([{ t: 6000, oi: 2 }], 'stale');
    await flush();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.filter((c) => c.path.includes('/oi-history'))).toHaveLength(2);
    expect(oiLoads.map((o) => o.points[0]!.oi)).toEqual([1, 2]);
  });

  it('says so when the Binance OI-history limit is reached, and tries again when told', async () => {
    const { data, calls, state, flush, events } = setup();
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5));
    await flush();
    calls[1]!.reject(new ApiError('OI history waiting for Binance limit', 503, 42_000));
    await flush();
    expect(state()).toEqual({ status: 'ready', oiNote: 'OI history waiting for Binance limit', shown: { symbolId: 'BTCUSDT_PERP', tf: '5m' } });
    await vi.advanceTimersByTimeAsync(41_000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    calls[2]!.resolve([{ t: 6000, oi: 1 }]);
    await flush();
    expect(state().oiNote).toBeUndefined();
    expect(events.at(-1)).toBe('oi 1');
  });

  it('waits at least 5 s before trying again', async () => {
    const { data, calls, flush } = setup();
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5));
    await flush();
    calls[1]!.reject(new ApiError('OI history waiting for Binance limit', 503, 200));
    await flush();
    await vi.advanceTimersByTimeAsync(4900);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toHaveLength(3);
  });

  it('retries any other OI failure quietly, waiting longer each time, until the history arrives', async () => {
    // A coin with too little history never deepens, so nothing else would ask for its OI again.
    const { data, calls, state, flush, events } = setup();
    const oiCalls = () => calls.filter((c) => c.path.includes('/oi-history'));
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5));
    await flush();
    oiCalls()[0]!.reject(new ApiError('Binance request failed: timeout', 502));
    await flush();
    expect(state()).toEqual({ status: 'ready', shown: { symbolId: 'BTCUSDT_PERP', tf: '5m' } });
    await vi.advanceTimersByTimeAsync(2999);
    expect(oiCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(oiCalls()).toHaveLength(2);
    oiCalls()[1]!.reject(new Error('The backend is not reachable'));
    await flush();
    await vi.advanceTimersByTimeAsync(5999);
    expect(oiCalls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    oiCalls()[2]!.resolve([{ t: 6000, oi: 1 }]);
    await flush();
    expect(events.at(-1)).toBe('oi 1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(oiCalls()).toHaveLength(3);
  });

  it('waits at most 30 s between OI retries', async () => {
    const { data, calls, flush } = setup();
    const oiCalls = () => calls.filter((c) => c.path.includes('/oi-history'));
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5));
    await flush();
    for (let i = 0; i < 6; i++) {
      oiCalls().at(-1)!.reject(new ApiError('Binance request failed', 502));
      await flush();
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(oiCalls()).toHaveLength(7);
  });

  it('does not retry OI history the backend refused as a bad request', async () => {
    const { data, calls, flush } = setup();
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5));
    await flush();
    calls[1]!.reject(new ApiError('unknown symbol', 400));
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.filter((c) => c.path.includes('/oi-history'))).toHaveLength(1);
  });

  it('a step cancels a pending OI retry', async () => {
    const { data, calls, flush } = setup();
    data.show('BTCUSDT_PERP', '5m');
    calls[0]!.resolve(bars(5));
    await flush();
    calls[1]!.reject(new ApiError('Binance request failed', 502));
    await flush();
    data.show('ETHUSDT_PERP', '5m');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls.filter((c) => c.path.includes('/oi-history') && c.path.includes('BTCUSDT'))).toHaveLength(1);
  });
});

describe('paneData: live messages and disposal', () => {
  it('passes klines of the shown pair and OI of the shown symbol only', async () => {
    const { data, events, answer } = setup();
    data.show('BTCUSDT_PERP', '5m');
    await answer(bars(5));
    events.length = 0;
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: bar(1) });
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '5m', bar: bar(2, 4) });
    chartFeed.emit({ type: 'oi', symbol: 'ETHUSDT_PERP', t: 9, oi: 9 });
    chartFeed.emit({ type: 'oi', symbol: 'BTCUSDT_PERP', t: 7000, oi: 12 });
    expect(events).toEqual(['bar 2 4', 'liveoi 7000 12']);
  });

  it('after dispose nothing reaches the chart: not a late answer, a retry, a deepening or a live bar', async () => {
    const { data, calls, events, states, flush } = setup();
    data.show('BTCUSDT_PERP', '1m');
    data.dispose();
    expect(calls[0]!.signal.aborted).toBe(true);
    const seen = states.length;
    calls[0]!.resolve(bars(499));
    await flush();
    chartFeed.emit({ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: bar(1) });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events).toEqual([]);
    expect(states).toHaveLength(seen);
    expect(calls).toHaveLength(1);
  });
});

describe('paneData: lane', () => {
  const run = async (lane?: 'active' | 'reference') => {
    const { data, calls, answer, flush } = setup(lane);
    data.show('BTCUSDT_PERP', '1d');
    await answer(bars(499));
    await vi.advanceTimersByTimeAsync(2000);
    calls[2]!.resolve(bars(1000));
    await flush();
    return calls.map((c) => c.path);
  };

  it('asks for candles, deeper candles and OI history in the reference lane', async () => {
    const paths = await run('reference');
    expect(paths).toHaveLength(4);
    for (const path of paths) expect(path).toContain('&lane=reference');
  });

  it('names no lane for the active panes', async () => {
    for (const lane of [undefined, 'active'] as const) {
      const paths = await run(lane);
      expect(paths).toHaveLength(4);
      for (const path of paths) expect(path).not.toContain('lane=');
    }
  });
});
