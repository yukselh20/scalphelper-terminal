import { describe, expect, it } from 'vitest';
import { BinanceHttpError } from './binanceRest';
import { Budget } from './budget';
import { CandleService } from './candles';
import { costOf } from './weights';

const MINUTE = Date.UTC(2026, 11, 1, 10, 20);
type Raw = { a: number; p: string; T: number };

function setup(answer: (params: Record<string, string | number>) => unknown) {
  const calls: Record<string, string | number>[] = [];
  const rest = {
    pausedUntil: () => 0,
    get: async (path: string, params: Record<string, string | number> = {}) => {
      expect(path).toBe('/fapi/v1/aggTrades');
      calls.push(params);
      return answer(params) as any;
    },
  };
  const ceilings = { weight: { active: 1, reference: 1, preload: 1, alerts: 1, sweep: 1, backfill: null }, oiHist: { active: 1, reference: 1, preload: 1, alerts: 1, sweep: null, backfill: 1 } };
  return { calls, service: new CandleService(rest, new Budget({ ceilings, concurrency: 5 })) };
}
const raw = (a: number, ms: number): Raw => ({ a, p: String(a), T: MINUTE + ms });

describe('minuteTrades', () => {
  it('one page for a quiet minute, at a weight of 20', async () => {
    const { calls, service } = setup(() => [raw(7, 5), raw(8, 59_999)]);
    expect(await service.minuteTrades('AUSDT_PERP', MINUTE)).toEqual([{ t: MINUTE + 5, price: 7 }, { t: MINUTE + 59_999, price: 8 }]);
    expect(calls).toEqual([{ symbol: 'AUSDT', startTime: MINUTE, endTime: MINUTE + 59_999, limit: 1000 }]);
    expect(costOf('/fapi/v1/aggTrades', calls[0])).toEqual({ budget: 'weight', weight: 20 });
  });

  it('goes on by id when a page is full, and drops what is after the minute', async () => {
    const all = Array.from({ length: 2300 }, (_, i) => raw(i + 1, i * 28));
    const { calls, service } = setup((p) => (p.fromId === undefined ? all.filter((t) => t.T <= Number(p.endTime)) : all.filter((t) => t.a >= Number(p.fromId))).slice(0, 1000));
    const got = await service.minuteTrades('AUSDT_PERP', MINUTE);
    expect(got).toHaveLength(all.filter((t) => t.T < MINUTE + 60_000).length);
    expect(calls.map((c) => c.fromId)).toEqual([undefined, 1001, 2001]);
  });

  it('null when Binance does not keep the minute any more; other errors and holes are thrown', async () => {
    const old = setup(() => {
      throw new BinanceHttpError(400, 'Binance 400 for /fapi/v1/aggTrades: {"code":-4166,"msg":"Search window is restricted to recent 2 days only."}');
    });
    expect(await old.service.minuteTrades('AUSDT_PERP', MINUTE)).toBeNull();
    const down = setup(() => {
      throw new BinanceHttpError(503, 'Binance 503');
    });
    await expect(down.service.minuteTrades('AUSDT_PERP', MINUTE)).rejects.toThrow('503');
    await expect(setup(() => [raw(7, 5), raw(9, 6)]).service.minuteTrades('AUSDT_PERP', MINUTE)).rejects.toThrow(/missing/);
    await expect(setup(() => ({ msg: 'x' })).service.minuteTrades('AUSDT_PERP', MINUTE)).rejects.toThrow();
  });
});
