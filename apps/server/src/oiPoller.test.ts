import type { SymbolInfo } from '@scalphelper/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BinanceHttpError } from './binanceRest';
import { loadConfig } from './config';
import { Budget } from './budget';
import { OiHistory } from './oiHistory';
import { OiPoller } from './oiPoller';
import { MarketStore } from './store';
import { fixture } from './testFixtures';

const MIN = 60_000;
const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: 'X', quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const tick = () => new Promise((r) => setTimeout(r, 0));

interface Call {
  path: string;
  symbol: string;
}

function setup(ids: string[], handler: (call: Call) => Promise<any> | any, opts: { concurrency?: number; sweepIntervalMs?: number } = {}) {
  const config = { ...loadConfig({}), backfillConcurrency: 3, ...(opts.sweepIntervalMs ? { sweepIntervalMs: opts.sweepIntervalMs } : {}) };
  const clock = { now: 1_794_440_000_000 };
  const calls: Call[] = [];
  const params: any[] = [];
  const stats = { inFlightHist: 0, peakHist: 0 };
  const rest = {
    pausedUntil: () => 0,
    get: async (path: string, query?: Record<string, string | number>) => {
      const call = { path, symbol: String(query?.symbol) };
      calls.push(call);
      params.push(query);
      const hist = path.includes('openInterestHist');
      if (hist) stats.peakHist = Math.max(stats.peakHist, ++stats.inFlightHist);
      try {
        return await handler(call);
      } finally {
        if (hist) stats.inFlightHist--;
      }
    },
  };
  const store = new MarketStore();
  const symbols = ids.map(sym);
  store.setSymbols(symbols);
  for (const id of ids) store.applyMark(id, { markPrice: 2, fundingRate: 0, nextFundingTime: 0 });
  store.takeDirty();
  const history = new OiHistory(config.oiWindowMs, config.oiRetentionMs);
  const budget = new Budget({ ceilings: config.ceilings, concurrency: opts.concurrency ?? 10 });
  const poller = new OiPoller({ rest: rest as any, budget, symbols: { all: () => symbols }, store, history, config, now: () => clock.now });
  return { poller, store, history, budget, calls, params, stats, clock };
}
const row = (store: MarketStore, id: string) => store.snapshot().find((r) => r.id === id)!;

describe('OiPoller.sweepOnce', () => {
  it('updates open interest for every symbol', async () => {
    const { poller, store, calls } = setup(['AUSDT_PERP', 'BUSDT_PERP'], ({ symbol }) => ({ symbol, openInterest: symbol === 'AUSDT' ? '100' : '50', time: 1 }));
    await poller.sweepOnce();
    expect(calls.map((c) => `${c.path} ${c.symbol}`).sort()).toEqual(['/fapi/v1/openInterest AUSDT', '/fapi/v1/openInterest BUSDT']);
    expect(row(store, 'AUSDT_PERP').oiUsd).toBe(200);
    expect(row(store, 'BUSDT_PERP').oiUsd).toBe(100);
  });

  it('fills OI change once the history covers the window', async () => {
    let oi = 100;
    const { poller, store, clock } = setup(['AUSDT_PERP'], () => ({ openInterest: String(oi) }));
    await poller.sweepOnce();
    expect(row(store, 'AUSDT_PERP').oiChgPct).toBeNull();
    clock.now += 15 * MIN;
    oi = 120;
    await poller.sweepOnce();
    expect(row(store, 'AUSDT_PERP').oiChgPct).toBeCloseTo(20, 10);
  });

  it('keeps the old value for a symbol whose request fails and still updates the others', async () => {
    let second = false;
    const { poller, store } = setup(['AUSDT_PERP', 'BUSDT_PERP', 'CUSDT_PERP'], ({ symbol }) => {
      if (second && symbol === 'BUSDT') throw new BinanceHttpError(429, 'slow down');
      if (second && symbol === 'CUSDT') return { unexpected: 'shape' };
      return { openInterest: second ? '70' : '10' };
    });
    await poller.sweepOnce();
    second = true;
    await expect(poller.sweepOnce()).resolves.toBeUndefined();
    expect(row(store, 'AUSDT_PERP').oiUsd).toBe(140);
    expect(row(store, 'BUSDT_PERP').oiUsd).toBe(20);
    expect(row(store, 'CUSDT_PERP').oiUsd).toBe(20);
  });

  it('stops showing OI and OI change as current when requests have failed for too long', async () => {
    let failing = false;
    const { poller, store, clock } = setup(['AUSDT_PERP'], () => {
      if (failing) throw new BinanceHttpError(418, 'banned');
      return { openInterest: '100' };
    });
    await poller.sweepOnce();
    clock.now += 15 * MIN;
    await poller.sweepOnce();
    expect(row(store, 'AUSDT_PERP').oiChgPct).toBe(0);
    expect(row(store, 'AUSDT_PERP').oiUsd).toBe(200);

    failing = true;
    clock.now += 2 * MIN;
    await poller.sweepOnce();
    expect(row(store, 'AUSDT_PERP').oiUsd).toBe(200);

    clock.now += 5 * MIN;
    await poller.sweepOnce();
    expect(row(store, 'AUSDT_PERP').oiChgPct).toBeNull();
    expect(row(store, 'AUSDT_PERP').oiUsd).toBeNull();
    expect(store.oiCoins('AUSDT_PERP')).toBeNull();
  });

  it('does not start a second sweep while one is running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { poller, calls } = setup(['AUSDT_PERP'], async () => {
      await gate;
      return { openInterest: '1' };
    });
    const first = poller.sweepOnce();
    await poller.sweepOnce();
    release();
    await first;
    expect(calls).toHaveLength(1);
  });
});

describe('OiPoller.backfill', () => {
  const hist = fixture<any[]>('openInterestHist.BTCUSDT.5m.json');

  it('seeds the history so OI change is available right after startup', async () => {
    const { poller, store, history, calls, clock } = setup(['BTCUSDT_PERP'], () => hist);
    clock.now = hist.at(-1).timestamp + 30_000;
    await poller.backfill();
    expect(calls).toEqual([{ path: '/futures/data/openInterestHist', symbol: 'BTCUSDT' }]);
    expect(history.samples('BTCUSDT_PERP')).toHaveLength(4);
    const expected = (Number(hist[3].sumOpenInterest) / Number(hist[0].sumOpenInterest) - 1) * 100;
    expect(row(store, 'BTCUSDT_PERP').oiChgPct).toBeCloseTo(expected, 8);
  });

  it('asks for four 5-minute points', async () => {
    const { poller, params } = setup(['BTCUSDT_PERP'], () => hist);
    await poller.backfill();
    expect(params[0]).toEqual({ symbol: 'BTCUSDT', period: '5m', limit: 4 });
  });

  it('never has more than backfillConcurrency requests in flight', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `S${i}USDT_PERP`);
    const { poller, stats } = setup(ids, async () => {
      await tick();
      return hist;
    });
    await poller.backfill();
    expect(stats.peakHist).toBe(3);
  });

  it('skips symbols whose history already covers the window', async () => {
    const { poller, history, calls, clock } = setup(['AUSDT_PERP', 'BUSDT_PERP'], () => hist);
    history.add('AUSDT_PERP', clock.now - 15 * MIN, 5);
    await poller.backfill();
    expect(calls.map((c) => c.symbol)).toEqual(['BUSDT']);
  });

  it('stops asking after Binance says to back off', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `S${i}USDT_PERP`);
    const { poller, calls } = setup(ids, async () => {
      await tick();
      throw new BinanceHttpError(429, 'too many');
    });
    await expect(poller.backfill()).resolves.toBeUndefined();
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it('carries on past a symbol with an unusable response', async () => {
    const { poller, history } = setup(['AUSDT_PERP', 'BUSDT_PERP'], ({ symbol }) => (symbol === 'AUSDT' ? { msg: 'nope' } : hist));
    await poller.backfill();
    expect(history.samples('AUSDT_PERP')).toEqual([]);
    expect(history.samples('BUSDT_PERP')).toHaveLength(4);
  });

  it('stops at its 40 % share of the OI-history limit, leaving the rest for charts', async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `S${i}USDT_PERP`);
    const { poller, calls, budget } = setup(ids, () => hist);
    await poller.backfill();
    expect(calls).toHaveLength(400);
    expect(budget.hasRoom('active', { budget: 'oiHist' })).toBe(true);
  });

  it('does not hold up a chart request made while the backfill is running', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `S${i}USDT_PERP`);
    const { poller, budget, calls } = setup(
      ids,
      async () => {
        await new Promise((r) => setTimeout(r, 5));
        return hist;
      },
      { concurrency: 3 },
    );
    const backfill = poller.backfill();
    await tick();
    let backfillCallsWhenChartFinished = -1;
    const chart = budget
      .run('active', { budget: 'weight', weight: 2 }, async () => {
        await new Promise((r) => setTimeout(r, 5));
        return 'chart';
      })
      .then((value) => {
        backfillCallsWhenChartFinished = calls.length;
        return value;
      });
    await expect(chart).resolves.toBe('chart');
    await backfill;
    expect(calls).toHaveLength(50);
    expect(backfillCallsWhenChartFinished).toBeLessThan(10);
  });
});

describe('OiPoller.onSweep', () => {
  it('tells listeners after each sweep and each fast poll', async () => {
    const { poller } = setup(['AUSDT_PERP'], () => ({ openInterest: '1' }));
    let calls = 0;
    poller.onSweep(() => calls++);
    await poller.sweepOnce();
    expect(calls).toBe(1);
    poller.setFast(['AUSDT_PERP']);
    await poller.pollFast();
    expect(calls).toBe(2);
    poller.setFast([]);
    await poller.pollFast();
    expect(calls).toBe(2);
  });
});

describe('OiPoller.pollFast', () => {
  it('polls every fast symbol, updates the store and notifies the listener', async () => {
    const { poller, store, calls, clock } = setup(['AUSDT_PERP', 'BUSDT_PERP', 'CUSDT_PERP'], () => ({ openInterest: '42' }));
    const seen: any[] = [];
    poller.onFastOi((id, t, oi) => seen.push([id, t, oi]));
    await poller.pollFast();
    expect(calls).toHaveLength(0);
    poller.setFast(['BUSDT_PERP', 'CUSDT_PERP', 'BUSDT_PERP']);
    await poller.pollFast();
    expect(calls).toEqual([
      { path: '/fapi/v1/openInterest', symbol: 'BUSDT' },
      { path: '/fapi/v1/openInterest', symbol: 'CUSDT' },
    ]);
    expect(seen).toEqual([
      ['BUSDT_PERP', clock.now, 42],
      ['CUSDT_PERP', clock.now, 42],
    ]);
    expect(row(store, 'BUSDT_PERP').oiUsd).toBe(84);
  });

  it('runs in the active lane: it still polls when the sweep lane is full', async () => {
    const { poller, budget, calls } = setup(['AUSDT_PERP'], () => ({ openInterest: '1' }));
    await budget.run('active', { budget: 'weight', weight: 1920 }, async () => {});
    expect(budget.hasRoom('sweep', { budget: 'weight', weight: 1 })).toBe(false);
    poller.setFast(['AUSDT_PERP']);
    await poller.pollFast();
    expect(calls).toHaveLength(1);
  });

  it('polls a symbol that only reference panels show in the reference lane', async () => {
    const { poller, budget } = setup(['AUSDT_PERP', 'BUSDT_PERP'], () => ({ openInterest: '1' }));
    const lanes: string[] = [];
    const run = budget.run.bind(budget);
    budget.run = ((lane, cost, fn) => {
      lanes.push(lane);
      return run(lane, cost, fn);
    }) as typeof budget.run;
    poller.setFast(['AUSDT_PERP', 'BUSDT_PERP'], ['BUSDT_PERP']);
    await poller.pollFast();
    expect(lanes.sort()).toEqual(['active', 'reference']);
  });

  it('does not stack up requests for a symbol whose poll is still in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { poller, calls } = setup(['AUSDT_PERP'], async () => {
      await gate;
      return { openInterest: '1' };
    });
    poller.setFast(['AUSDT_PERP']);
    const first = poller.pollFast();
    await poller.pollFast();
    await poller.pollFast();
    release();
    await first;
    expect(calls).toHaveLength(1);
  });

  it('swallows request failures', async () => {
    const { poller } = setup(['AUSDT_PERP'], () => {
      throw new Error('down');
    });
    poller.setFast(['AUSDT_PERP']);
    await expect(poller.pollFast()).resolves.toBeUndefined();
  });

  it('does not notify for a symbol that left the fast set while the request was in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { poller } = setup(['AUSDT_PERP', 'BUSDT_PERP'], async () => {
      await gate;
      return { openInterest: '1' };
    });
    const seen: string[] = [];
    poller.onFastOi((id) => seen.push(id));
    poller.setFast(['AUSDT_PERP']);
    const pending = poller.pollFast();
    poller.setFast(['BUSDT_PERP']);
    release();
    await pending;
    expect(seen).toEqual([]);
  });
});

describe('OiPoller paced sweep', () => {
  afterEach(() => vi.useRealTimers());
  const ids = Array.from({ length: 756 }, (_, i) => `S${i}USDT_PERP`);

  it('spreads its requests evenly over 90 % of the interval instead of bursting', async () => {
    vi.useFakeTimers();
    const sentAt: number[] = [];
    const { poller } = setup(ids, () => {
      sentAt.push(Date.now());
      return { openInterest: '1' };
    });
    const started = Date.now();
    const sweep = poller.sweepOnce(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sentAt.length).toBeGreaterThan(20);
    expect(sentAt.length).toBeLessThan(40); // 756 over 27 s is 28 per second
    await vi.advanceTimersByTimeAsync(30_000);
    await sweep;
    expect(sentAt).toHaveLength(756);
    expect(sentAt.at(-1)! - started).toBeGreaterThan(26_000);
    expect(sentAt.at(-1)! - started).toBeLessThanOrEqual(27_100);
  });

  it('starts the next sweep one interval after the last, and reports a period equal to the target', async () => {
    vi.useFakeTimers();
    let n = 0;
    const { poller, clock } = setup(['AUSDT_PERP', 'BUSDT_PERP'], ({ path }) => (path.includes('Hist') ? [] : (n++, { openInterest: '1' })));
    const base = clock.now - Date.now();
    vi.spyOn(Date, 'now'); // keep the poller's clock in step with the fake timers
    (poller as any).now = () => base + Date.now();
    poller.start();
    await vi.advanceTimersByTimeAsync(29_000);
    expect(n).toBe(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(n).toBe(4);
    expect(poller.sweepStats()).toEqual({ targetSec: 30, actualSec: 30 });
    poller.stop();
  });

  it('gets slower, not burstier, when its lane has to wait, and says so', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_794_441_600_000); // the start of a minute
    let n = 0;
    const { poller, budget, clock } = setup(['AUSDT_PERP', 'BUSDT_PERP'], ({ path }) => (path.includes('Hist') ? [] : (n++, { openInterest: '1' })));
    const base = clock.now - Date.now();
    (poller as any).now = () => base + Date.now();
    // Something else on this IP has used the whole sweep share for this minute.
    budget.noteHeader(1920, Date.now());
    poller.start();
    await vi.advanceTimersByTimeAsync(45_000);
    expect(n).toBe(0);
    expect(poller.sweepStats().actualSec).toBeGreaterThanOrEqual(45);
    await vi.advanceTimersByTimeAsync(20_000); // the minute rolled over: the sweep goes through
    expect(n).toBeGreaterThanOrEqual(2);
    poller.stop();
  });
});
