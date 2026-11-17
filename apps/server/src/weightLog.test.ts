import { describe, expect, it } from 'vitest';
import type { BinanceRest } from './binanceRest';
import { WeightLog } from './weightLog';

function fakeRest(fail = new Set<string>()): BinanceRest {
  return {
    get: async (path: string) => {
      if (fail.has(path)) throw new Error('boom');
      return {} as any;
    },
    pausedUntil: () => 0,
  };
}

describe('WeightLog', () => {
  it('sums the counted weight of every call per endpoint for each minute', async () => {
    let clock = 60_000 * 10 + 5_000;
    const log = new WeightLog({ now: () => clock });
    const rest = log.wrap(fakeRest());
    await rest.get('/fapi/v1/openInterest', { symbol: 'BTCUSDT' });
    await rest.get('/fapi/v1/openInterest', { symbol: 'ETHUSDT' });
    await rest.get('/fapi/v1/depth', { symbol: 'BTCUSDT', limit: 1000 });
    await rest.get('/fapi/v1/klines', { symbol: 'BTCUSDT', interval: '1h', limit: 499 });
    await rest.get('/futures/data/openInterestHist', { symbol: 'BTCUSDT', period: '5m', limit: 4 });
    log.noteHeader(30, clock);
    clock += 60_000;
    expect(log.take()).toEqual([
      {
        minuteStartMs: 600_000,
        counted: 24,
        header: 30,
        endpoints: [
          { path: '/fapi/v1/depth', calls: 1, weight: 20 },
          { path: '/fapi/v1/klines', calls: 1, weight: 2 },
          { path: '/fapi/v1/openInterest', calls: 2, weight: 2 },
          { path: '/futures/data/openInterestHist', calls: 1, weight: 0 },
        ],
        lanes: [],
      },
    ]);
    expect(log.take()).toEqual([]);
  });

  it('counts calls that fail too: Binance charges them', async () => {
    const log = new WeightLog({ now: () => 0 });
    const rest = log.wrap(fakeRest(new Set(['/fapi/v1/depth'])));
    await expect(rest.get('/fapi/v1/depth', { symbol: 'BTCUSDT', limit: 1000 })).rejects.toThrow('boom');
    expect(log.take({ includeCurrent: true })[0]?.endpoints).toEqual([{ path: '/fapi/v1/depth', calls: 1, weight: 20 }]);
  });

  it('keeps the largest header per minute of the request start, and none when no header came', async () => {
    let clock = 0;
    const log = new WeightLog({ now: () => clock });
    const rest = log.wrap(fakeRest());
    await rest.get('/fapi/v1/ping');
    log.noteHeader(40, 0);
    log.noteHeader(35, 0);
    clock = 60_000;
    await rest.get('/fapi/v1/ping');
    clock = 120_000;
    const minutes = log.take();
    expect(minutes.map((m) => m.header)).toEqual([40, null]);
  });

  it('counts weight and OI-history starts per budget lane, and prints them after the endpoints', () => {
    const log = new WeightLog({ now: () => 0 });
    log.noteLane('alerts', { budget: 'oiHist' });
    log.noteLane('alerts', { budget: 'weight', weight: 2 });
    log.noteLane('alerts', { budget: 'oiHist' });
    log.noteLane('sweep', { budget: 'weight', weight: 1 });
    const [minute] = log.take({ includeCurrent: true });
    expect(minute!.lanes).toEqual([
      { lane: 'alerts', weight: 2, oiHist: 2 },
      { lane: 'sweep', weight: 1, oiHist: 0 },
    ]);
    expect(WeightLog.format(minute!)).toBe('Weight 00:00 UTC: header none, counted 0 |  | lanes: alerts 2 w + 2 oiHist, sweep 1 w + 0 oiHist');
  });

  it('formats a minute as one line, heaviest endpoint first', () => {
    const line = WeightLog.format({
      minuteStartMs: Date.UTC(2026, 10, 17, 12, 3),
      counted: 1532,
      header: 1610,
      endpoints: [
        { path: '/fapi/v1/klines', calls: 4, weight: 8 },
        { path: '/fapi/v1/openInterest', calls: 1484, weight: 1484 },
        { path: '/fapi/v1/depth', calls: 2, weight: 40 },
      ],
      lanes: [],
    });
    expect(line).toBe('Weight 12:03 UTC: header 1610, counted 1532 | /fapi/v1/openInterest 1484 (1484 calls), /fapi/v1/depth 40 (2 calls), /fapi/v1/klines 8 (4 calls)');
  });
});
