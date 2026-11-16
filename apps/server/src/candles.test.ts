import { TIMEFRAMES } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { CandleService, forwardFillOi, oiAtClose, parseKlines } from './candles';
import { Budget } from './budget';
import { loadConfig } from './config';
import { fixture } from './testFixtures';

const klines = fixture<any[][]>('klines.BTCUSDT.1h.json');
const hist = fixture<any[]>('openInterestHist.BTCUSDT.5m.json');

describe('parseKlines', () => {
  it('converts Binance rows to candles with the open time in seconds', () => {
    const candles = parseKlines(klines);
    const first = klines[0]!;
    expect(candles).toHaveLength(klines.length);
    expect(candles[0]).toEqual({ t: first[0] / 1000, o: Number(first[1]), h: Number(first[2]), l: Number(first[3]), c: Number(first[4]), v: Number(first[5]) });
  });

  it('skips malformed rows and tolerates non-arrays', () => {
    expect(parseKlines([['x'], null as any, klines[0]!])).toHaveLength(1);
    expect(parseKlines({ msg: 'error' } as any)).toEqual([]);
  });
});

describe('oiAtClose', () => {
  it('gives each candle only a point from its own span, so a hole in the history stays a hole', () => {
    const points = [{ tMs: 300_000, oi: 1 }, { tMs: 900_000, oi: 3 }];
    expect(oiAtClose([0, 300, 600, 900], 300, points)).toEqual([{ t: 0, oi: 1 }, { t: 600, oi: 3 }]);
  });

  it('takes the newest point after the open and up to the close, never the one at the open', () => {
    const points = [{ tMs: 0, oi: 9 }, { tMs: 100_000, oi: 1 }, { tMs: 300_000, oi: 2 }];
    expect(oiAtClose([0], 300, points)).toEqual([{ t: 0, oi: 2 }]);
    expect(oiAtClose([300], 300, points)).toEqual([]);
  });
});

describe('forwardFillOi', () => {
  const points = [
    { tMs: 300_000, oi: 10 },
    { tMs: 600_000, oi: 20 },
  ];

  it('steps 5-minute points across 1-minute candles, using the value known at each bar close', () => {
    const candleTimes = [0, 60, 120, 180, 240, 300, 360, 420, 480, 540, 600];
    expect(forwardFillOi(candleTimes, points)).toEqual([
      { t: 240, oi: 10 },
      { t: 300, oi: 10 },
      { t: 360, oi: 10 },
      { t: 420, oi: 10 },
      { t: 480, oi: 10 },
      { t: 540, oi: 20 },
      { t: 600, oi: 20 },
    ]);
  });

  it('gives the last, still-open candle the newest point', () => {
    expect(forwardFillOi([0, 3600], [{ tMs: 3_600_000, oi: 1 }, { tMs: 5_000_000, oi: 7 }])).toEqual([
      { t: 0, oi: 1 },
      { t: 3600, oi: 7 },
    ]);
  });

  it('leaves out candles older than the OI history', () => {
    expect(forwardFillOi([0, 60, 120], [{ tMs: 170_000, oi: 5 }])).toEqual([{ t: 120, oi: 5 }]);
  });

  it('returns nothing when either side is empty', () => {
    expect(forwardFillOi([0, 60], [])).toEqual([]);
    expect(forwardFillOi([], points)).toEqual([]);
  });

  it('sorts unsorted points and ignores non-finite ones', () => {
    expect(forwardFillOi([0, 60], [{ tMs: 60_000, oi: 2 }, { tMs: 30_000, oi: 1 }, { tMs: 40_000, oi: Number.NaN }])).toEqual([
      { t: 0, oi: 2 },
      { t: 60, oi: 2 },
    ]);
  });
});

describe('CandleService', () => {
  function setup(body?: unknown) {
    const calls: Array<{ path: string; params: any }> = [];
    const rest = {
      pausedUntil: () => 0,
      get: async (path: string, params?: any) => {
        calls.push({ path, params });
        return (body ?? (path.includes('klines') ? klines : hist)) as any;
      },
    };
    const budget = new Budget({ ceilings: loadConfig({}).ceilings, concurrency: 4 });
    return { service: new CandleService(rest, budget), calls, budget };
  }

  it('requests klines with the Binance interval for each timeframe', async () => {
    const { service, calls } = setup();
    for (const tf of TIMEFRAMES) await service.candles('BTCUSDT_PERP', tf.id, 499, 'active');
    expect(calls.map((c) => c.params.interval)).toEqual(['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1M']);
    expect(calls[0]).toEqual({ path: '/fapi/v1/klines', params: { symbol: 'BTCUSDT', interval: '1m', limit: 499 } });
  });

  it('spends the weight of the request in the budget', async () => {
    const { service, budget } = setup();
    await service.candles('BTCUSDT_PERP', '1m', 499, 'active');
    await service.candles('BTCUSDT_PERP', '1m', 1000, 'preload');
    await service.oiHist('BTCUSDT_PERP', '5m', 'active');
    expect(budget.snapshot()).toMatchObject({ weight: { used: 7 }, oiHist: { used: 1 } });
  });

  it('requests OI history for the period, 500 points, in coins', async () => {
    const { service, calls } = setup();
    const points = await service.oiHist('BTCUSDT_PERP', '5m', 'active');
    expect(calls[0]).toEqual({ path: '/futures/data/openInterestHist', params: { symbol: 'BTCUSDT', period: '5m', limit: 500 } });
    expect(points.at(-1)).toEqual({ tMs: hist.at(-1).timestamp, oi: Number(hist.at(-1).sumOpenInterest) });
  });

  it('asks for an older page of OI history with endTime', async () => {
    const { service, calls } = setup();
    await service.oiHist('BTCUSDT_PERP', '15m', 'backfill', 1_794_000_000_000);
    expect(calls[0]).toEqual({ path: '/futures/data/openInterestHist', params: { symbol: 'BTCUSDT', period: '15m', limit: 500, endTime: 1_794_000_000_000 } });
  });

  it('returns no OI points when Binance answers with something unexpected', async () => {
    await expect(setup({ msg: 'nope' }).service.oiHist('BTCUSDT_PERP', '1h', 'active')).resolves.toEqual([]);
    await expect(setup([{ timestamp: 'x' }, null]).service.oiHist('BTCUSDT_PERP', '1h', 'active')).resolves.toEqual([]);
  });
});
