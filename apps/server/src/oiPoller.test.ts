import type { SymbolInfo } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { BinanceHttpError } from './binanceRest';
import { loadConfig } from './config';
import { PriorityLimiter } from './limiter';
import { OiHistory } from './oiHistory';
import { OiPoller } from './oiPoller';
import { MarketStore } from './store';
import { fixture } from './testFixtures';

const MIN = 60_000;
const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: 'X', quote: 'USDT', priceDecimals: 2, fundingIntervalHours: 8 });
const tick = () => new Promise((r) => setTimeout(r, 0));

interface Call {
  path: string;
  symbol: string;
}

function setup(ids: string[], handler: (call: Call) => Promise<any> | any, opts: { concurrency?: number } = {}) {
  const config = { ...loadConfig({}), backfillConcurrency: 3 };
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
  const limiter = new PriorityLimiter(opts.concurrency ?? 10);
  const poller = new OiPoller({ rest: rest as any, limiter, symbols: { all: () => symbols }, store, history, config, now: () => clock.now });
  return { poller, store, history, limiter, calls, params, stats, clock };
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

  it('is not held up behind a sweep that is queued on the same limiter', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `S${i}USDT_PERP`);
    const order: string[] = [];
    const { poller } = setup(
      ids,
      async ({ path }) => {
        order.push(path.includes('Hist') ? 'hist' : 'oi');
        await tick();
        return path.includes('Hist') ? hist : { openInterest: '1' };
      },
      { concurrency: 4 },
    );
    const sweep = poller.sweepOnce();
    const backfill = poller.backfill();
    await Promise.all([sweep, backfill]);
    const lastHist = order.lastIndexOf('hist');
    const sweepCallsAfterBackfill = order.slice(lastHist).filter((c) => c === 'oi').length;
    expect(sweepCallsAfterBackfill).toBeGreaterThan(0);
    expect(order.slice(0, 20).filter((c) => c === 'hist').length).toBeGreaterThanOrEqual(8);
  });

  it('does not starve a high-priority request made while the backfill is running', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `S${i}USDT_PERP`);
    const { poller, limiter, calls } = setup(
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
    const chart = limiter
      .run(async () => {
        await new Promise((r) => setTimeout(r, 5));
        return 'chart';
      }, 'high')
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

describe('OiPoller.pollSelected', () => {
  it('polls only the selected symbol, updates the store and notifies the listener', async () => {
    const { poller, store, calls, clock } = setup(['AUSDT_PERP', 'BUSDT_PERP'], () => ({ openInterest: '42' }));
    const seen: any[] = [];
    poller.onSelectedOi((id, t, oi) => seen.push([id, t, oi]));
    await poller.pollSelected();
    expect(calls).toHaveLength(0);
    poller.setSelected('BUSDT_PERP');
    await poller.pollSelected();
    expect(calls).toEqual([{ path: '/fapi/v1/openInterest', symbol: 'BUSDT' }]);
    expect(seen).toEqual([['BUSDT_PERP', clock.now, 42]]);
    expect(row(store, 'BUSDT_PERP').oiUsd).toBe(84);
  });

  it('does not stack up requests when a poll is still in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { poller, calls } = setup(['AUSDT_PERP'], async () => {
      await gate;
      return { openInterest: '1' };
    });
    poller.setSelected('AUSDT_PERP');
    const first = poller.pollSelected();
    await poller.pollSelected();
    await poller.pollSelected();
    release();
    await first;
    expect(calls).toHaveLength(1);
  });

  it('swallows request failures', async () => {
    const { poller } = setup(['AUSDT_PERP'], () => {
      throw new Error('down');
    });
    poller.setSelected('AUSDT_PERP');
    await expect(poller.pollSelected()).resolves.toBeUndefined();
  });

  it('does not notify if the selection changed while the request was in flight', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { poller } = setup(['AUSDT_PERP', 'BUSDT_PERP'], async () => {
      await gate;
      return { openInterest: '1' };
    });
    const seen: string[] = [];
    poller.onSelectedOi((id) => seen.push(id));
    poller.setSelected('AUSDT_PERP');
    const pending = poller.pollSelected();
    poller.setSelected('BUSDT_PERP');
    release();
    await pending;
    expect(seen).toEqual([]);
  });
});
