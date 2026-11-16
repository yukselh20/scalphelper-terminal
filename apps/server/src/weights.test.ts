import { describe, expect, it } from 'vitest';
import { fixture } from './testFixtures';
import { costOf, klineWeight } from './weights';

interface Recorded {
  limit: number;
  calls: { path: string; params: Record<string, string>; usedBefore: number | null; usedAfter: number | null }[];
}

describe('costOf', () => {
  const recorded = fixture<Recorded>('weights.json');

  it('matches every weight recorded from live Binance headers', () => {
    const withHeader = recorded.calls.filter((c) => c.usedBefore != null && c.usedAfter != null);
    expect(withHeader.length).toBeGreaterThanOrEqual(10);
    for (const call of withHeader) {
      expect(costOf(call.path, call.params), `${call.path} ${JSON.stringify(call.params)}`).toEqual({
        budget: 'weight',
        weight: call.usedAfter! - call.usedBefore!,
      });
    }
  });

  it('counts the OI history endpoints against their own request limit', () => {
    expect(costOf('/futures/data/openInterestHist', { symbol: 'BTCUSDT', period: '5m', limit: 500 })).toEqual({ budget: 'oiHist' });
    expect(costOf('/futures/data/globalLongShortAccountRatio')).toEqual({ budget: 'oiHist' });
  });

  it('charges fundingInfo nothing: Binance sends no weight header for it', () => {
    expect(recorded.calls.find((c) => c.path === '/fapi/v1/fundingInfo')?.usedAfter).toBeNull();
    expect(costOf('/fapi/v1/fundingInfo')).toEqual({ budget: 'weight', weight: 0 });
  });

  it('charges the depth snapshot by its limit tiers', () => {
    const w = (limit: number) => costOf('/fapi/v1/depth', { symbol: 'BTCUSDT', limit });
    expect([5, 50].map(w)).toEqual([{ budget: 'weight', weight: 2 }, { budget: 'weight', weight: 2 }]);
    expect([51, 100].map(w)).toEqual([{ budget: 'weight', weight: 5 }, { budget: 'weight', weight: 5 }]);
    expect([101, 500].map(w)).toEqual([{ budget: 'weight', weight: 10 }, { budget: 'weight', weight: 10 }]);
    expect(w(1000)).toEqual({ budget: 'weight', weight: 20 });
  });

  it('charges an unknown fapi path 1', () => {
    expect(costOf('/fapi/v1/somethingNew')).toEqual({ budget: 'weight', weight: 1 });
  });
});

describe('klineWeight', () => {
  it('follows the recorded tiers', () => {
    expect([1, 100, 101, 499, 500, 501, 1000, 1001, 1500].map(klineWeight)).toEqual([1, 1, 2, 2, 2, 5, 5, 10, 10]);
  });

  it('charges the default limit of 500 when none is given', () => {
    expect(costOf('/fapi/v1/klines', { symbol: 'BTCUSDT', interval: '1h' })).toEqual({ budget: 'weight', weight: 2 });
  });
});
