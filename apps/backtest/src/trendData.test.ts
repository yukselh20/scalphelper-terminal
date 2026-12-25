import { describe, expect, it } from 'vitest';
import type { KlineCols } from './parse';
import { cols } from './testKlines';
import { dailySeries, eligibleSegments, splitSegments, type DayAxis } from './trendData';

const BAR = 900_000;
const DAY = 86_400_000;
const D0 = Date.UTC(2024, 0, 1);
const axis = (days: number): DayAxis => ({ startMs: D0, days });

/** Bars from D0 for `n` bars: open = close = price(i), volume qv(i). `skip` leaves a hole. */
function bars(n: number, price: (i: number) => number, qv: (i: number) => number = () => 10, skip: (i: number) => boolean = () => false): KlineCols {
  const out = [];
  for (let i = 0; i < n; i++) if (!skip(i)) out.push({ t: D0 + i * BAR, o: price(i), c: price(i) + 0.5, qv: qv(i) });
  return cols(out);
}

describe('splitSegments', () => {
  const end = (n: number) => D0 + n * BAR;

  it('keeps a coin that trades to the end of the data as one segment', () => {
    expect(splitSegments(bars(200, () => 5), { dataEndMs: end(200) })).toEqual([{ from: 0, to: 200 }]);
  });

  it('ends a coin at the first bar of a zero-volume run of 24 h, however long the flat bars go on', () => {
    expect(splitSegments(bars(400, () => 5, (i) => (i < 100 ? 10 : 0)), { dataEndMs: end(400) })).toEqual([{ from: 0, to: 100 }]);
  });

  it('keeps a zero-volume run shorter than 24 h', () => {
    expect(splitSegments(bars(400, () => 5, (i) => (i >= 100 && i < 195 ? 0 : 10)), { dataEndMs: end(400) })).toEqual([{ from: 0, to: 400 }]);
  });

  it('starts a new segment when the ticker trades again after a dead stretch', () => {
    expect(splitSegments(bars(400, () => 5, (i) => (i >= 100 && i < 200 ? 0 : 10)), { dataEndMs: end(400) })).toEqual([{ from: 0, to: 100 }, { from: 200, to: 400 }]);
  });

  it('drops trailing zero-volume bars of any length when the files end before the data does', () => {
    expect(splitSegments(bars(100, () => 5, (i) => (i < 90 ? 10 : 0)), { dataEndMs: end(500) })).toEqual([{ from: 0, to: 90 }]);
  });

  it('keeps an archive hole inside one segment', () => {
    expect(splitSegments(bars(600, () => 5, () => 10, (i) => i >= 200 && i < 480), { dataEndMs: end(600) })).toEqual([{ from: 0, to: 320 }]);
  });

  it('breaks at an onboard date more than 3 days after the first bar, and not at an earlier one', () => {
    const k = bars(800, () => 5);
    expect(splitSegments(k, { dataEndMs: end(800), onboardMs: D0 + 400 * BAR + 60_000 })).toEqual([{ from: 0, to: 400 }, { from: 400, to: 800 }]);
    expect(splitSegments(k, { dataEndMs: end(800), onboardMs: D0 + 2 * DAY })).toEqual([{ from: 0, to: 800 }]);
  });

  it('has no segment for a coin that never traded', () => {
    expect(splitSegments(bars(400, () => 5, () => 0), { dataEndMs: end(400) })).toEqual([]);
  });
});

describe('dailySeries', () => {
  const make = (k: KlineCols, opts: Partial<Parameters<typeof dailySeries>[1]> = {}) =>
    dailySeries(k, { binance: 'XUSDT', axis: axis(6), funding: [], missingFundingMonths: new Set(), dataEndMs: D0 + 6 * DAY, ...opts });

  it('takes the 00:00 close from the bar opened at 23:45 and the trade price from the 00:15 open', () => {
    const [s] = make(bars(6 * 96, (i) => 100 + i));
    expect(s!.close[1]).toBe(100 + 95 + 0.5);
    expect(s!.px[1]).toBe(100 + 97);
    expect(s!.close[0]).toBeNaN();
  });

  it('the 00:00 close and past volume do not move when every later bar changes', () => {
    const a = make(bars(6 * 96, (i) => 100 + i, (i) => 1 + i))[0]!;
    const b = make(bars(6 * 96, (i) => (i >= 2 * 96 ? 9_999 : 100 + i), (i) => (i >= 2 * 96 ? 7 : 1 + i)))[0]!;
    expect([...b.close.slice(1, 3)]).toEqual([...a.close.slice(1, 3)]);
    expect([...b.qv.slice(0, 2)]).toEqual([...a.qv.slice(0, 2)]);
    expect(b.close[3]).not.toBe(a.close[3]);
  });

  it('sums quote volume over the UTC day', () => {
    expect(make(bars(6 * 96, () => 5, () => 2))[0]!.qv[3]).toBe(192);
  });

  it('carries the last price through a hole, with no trade price', () => {
    const [s] = make(bars(6 * 96, (i) => 100 + i, () => 10, (i) => i >= 96 && i < 3 * 96));
    expect(s!.px[1]).toBeNaN();
    expect(s!.px[2]).toBeNaN();
    expect(s!.close[2]).toBe(195.5);
    expect(s!.close[3]).toBe(195.5);
    expect(s!.px[3]).toBe(100 + 3 * 96 + 1);
  });

  it('a delisted coin keeps its last traded price, never the frozen bars after it', () => {
    const [s] = make(bars(6 * 96, (i) => (i < 150 ? 100 : 777), (i) => (i < 150 ? 10 : 0)));
    expect(s!.endMs).toBe(D0 + 150 * BAR);
    expect(s!.px[2]).toBeNaN();
    expect(s!.close[5]).toBe(100.5);
  });

  it('funding per unit = rate × price at the settlement, over (00:15, next 00:15]', () => {
    const k = bars(6 * 96, (i) => 100 + i);
    // 15 ms late as in the files. 00:00 of day 1 belongs to day 0's window, 08:00 of day 1 to day 1's.
    const [s] = make(k, { funding: [{ tMs: D0 + DAY + 15, rate: 0.001 }, { tMs: D0 + DAY + 8 * 3_600_000 + 9, rate: -0.002 }] });
    expect(s!.fund[0]).toBeCloseTo(0.001 * (100 + 96), 12);
    expect(s!.fund[1]).toBeCloseTo(-0.002 * (100 + 96 + 32), 12);
    expect(s!.fund[2]).toBe(0);
  });

  it('charges no funding after the coin stopped trading', () => {
    const [s] = make(bars(6 * 96, () => 100, (i) => (i < 150 ? 10 : 0)), { funding: [{ tMs: D0 + 2 * DAY, rate: 0.01 }] });
    expect(s!.fund.every((v) => v === 0)).toBe(true);
  });

  it('flags the days of a month without a funding file', () => {
    const [s] = make(bars(6 * 96, () => 100), { missingFundingMonths: new Set(['2024-01']) });
    expect(s!.fundMissing[2]).toBe(1);
    expect(make(bars(6 * 96, () => 100))[0]!.fundMissing[2]).toBe(0);
  });
});

describe('eligibleSegments', () => {
  const seg = (startDay: number) => ({ startMs: D0 + startDay * DAY });
  const info = (extra: object) => ({ contractType: 'PERPETUAL', underlyingType: 'COIN', ...extra });

  it('keeps crypto, listed or not', () => {
    expect(eligibleSegments('XUSDT', info({}), [seg(0)])).toHaveLength(1);
    expect(eligibleSegments('LUNAUSDT', undefined, [seg(0)])).toHaveLength(1);
  });

  it('drops index contracts and stablecoins, the unlisted index names included', () => {
    expect(eligibleSegments('BTCDOMUSDT', info({ underlyingType: 'INDEX' }), [seg(0)])).toEqual([]);
    expect(eligibleSegments('FOOTBALLUSDT', undefined, [seg(0)])).toEqual([]);
    expect(eligibleSegments('BLUEBIRDUSDT', undefined, [seg(0)])).toEqual([]);
    expect(eligibleSegments('USDCUSDT', info({}), [seg(0)])).toEqual([]);
  });

  it('drops TradFi, but keeps the older crypto coin of a reused ticker', () => {
    const tradfi = info({ contractType: 'TRADIFI_PERPETUAL', underlyingType: 'EQUITY', onboardDate: D0 + 50 * DAY + 300_000 });
    expect(eligibleSegments('ANTUSDT', tradfi, [seg(0), seg(50)])).toEqual([seg(0)]);
  });
});
