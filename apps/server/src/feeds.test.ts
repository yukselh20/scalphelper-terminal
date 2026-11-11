import { describe, expect, it } from 'vitest';
import { parseKline, parseMarkArr, parseTickerArr } from './feeds';
import { fixture } from './testFixtures';

describe('parseTickerArr', () => {
  it('reads price, 24h change and USD volume as numbers', () => {
    const frame = fixture('ws.ticker.json');
    const raw = frame.data.find((d: any) => d.s === 'BTCUSDT');
    const rows = parseTickerArr(frame.data);
    expect(rows.find((r) => r.id === 'BTCUSDT_PERP')).toEqual({
      id: 'BTCUSDT_PERP',
      price: Number(raw.c),
      chgPct: Number(raw.P),
      volUsd: Number(raw.q),
    });
    expect(rows).toHaveLength(frame.data.length);
  });

  it('skips broken entries and tolerates non-arrays', () => {
    expect(parseTickerArr([{ s: 'BTCUSDT', c: 'abc', P: '1', q: '2' }, null, { c: '1' }])).toEqual([]);
    expect(parseTickerArr({ nope: true })).toEqual([]);
  });
});

describe('parseMarkArr', () => {
  it('reads mark price, funding rate in percent and next funding time', () => {
    const frame = fixture('ws.markPrice.json');
    const raw = frame.data.find((d: any) => d.s === 'ETHUSDT');
    const row = parseMarkArr(frame.data).find((r) => r.id === 'ETHUSDT_PERP')!;
    expect(row.markPrice).toBe(Number(raw.p));
    expect(row.fundingRate).toBeCloseTo(Number(raw.r) * 100, 10);
    expect(row.nextFundingTime).toBe(raw.T);
  });

  it('converts a 0.0001 rate to 0.01 percent', () => {
    expect(parseMarkArr([{ s: 'XUSDT', p: '2', r: '0.00010000', T: 5 }])[0]!.fundingRate).toBeCloseTo(0.01, 10);
  });
});

describe('parseKline', () => {
  it('reads a kline frame with the open time in seconds', () => {
    const frame = fixture('ws.kline.json');
    const k = frame.data.k;
    expect(parseKline(frame.data)).toEqual({
      symbolId: 'BTCUSDT_PERP',
      interval: '1m',
      closed: k.x,
      bar: { t: k.t / 1000, o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v) },
    });
  });

  it('maps the monthly interval back to 1mo, not 1m', () => {
    const frame = structuredClone(fixture('ws.kline.json'));
    frame.data.k.i = '1M';
    expect(parseKline(frame.data)!.interval).toBe('1mo');
  });

  it('returns null for anything that is not a kline', () => {
    expect(parseKline({ e: 'aggTrade' })).toBeNull();
    expect(parseKline(null)).toBeNull();
    expect(parseKline({ e: 'kline', s: 'BTCUSDT', k: { i: '3m' } })).toBeNull();
  });
});
