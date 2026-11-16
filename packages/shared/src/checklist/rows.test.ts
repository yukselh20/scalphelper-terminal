import { describe, expect, it } from 'vitest';
import { cleanParams } from '../indicators/registry';
import { fromCloses } from '../indicators/testSeries';
import type { Candle } from '../types';
import { getCheck } from './registry';
import { checkData, symbolInfo, watchRow } from './testData';
import type { CheckData } from './types';

const evaluate = (defId: string, data: CheckData, params = {}) => {
  const def = getCheck(defId)!;
  return def.evaluate(data, cleanParams(def, params));
};
/** `count` closed bars of volume `v`, then one closed bar of volume `last`, then the forming bar. */
const volumes = (count: number, v: number, last: number, forming = 999): Candle[] =>
  [...new Array(count).fill(v), last, forming].map((vol, i) => ({ t: i * 14400, o: 1, h: 1, l: 1, c: 1, v: vol }));

describe('volume', () => {
  it('volume: text has the 24h volume, the rank and the 4h bar against its 20-bar average, and never leans', () => {
    const data = checkData({ row: watchRow(), rank: { position: 9, of: 380 }, candles: { '4h': volumes(20, 10, 18) } });
    expect(evaluate('volume', data)).toEqual({ lean: 'neutral', text: '$412M 24h · #9 of 380 · 4h bar 1.8× avg' });
    expect(evaluate('volume', { ...data, rank: null }).text).toBe('$412M 24h · 4h bar 1.8× avg');
    expect(evaluate('volume', { ...data, candles: { '4h': volumes(19, 10, 18) } }).text).toBe('$412M 24h · #9 of 380');
    expect(evaluate('volume', { ...data, candles: {} }).text).toBe('$412M 24h · #9 of 380');
    expect(getCheck('volume')!.role).toBe('condition');
  });

  it('volume: the forming bar is not the "last bar"', () => {
    const data = checkData({ row: watchRow(), candles: { '4h': volumes(20, 10, 5, 1_000_000) } });
    expect(evaluate('volume', data).text).toBe('$412M 24h · 4h bar 0.5× avg');
  });

  it('volume: n/a while the watchlist row is missing', () => {
    expect(evaluate('volume', checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it('volume needs the row and 4h candles', () => {
    expect(getCheck('volume')!.needs({ avgBars: 20 })).toEqual([{ kind: 'row' }, { kind: 'candles', tf: '4h' }]);
  });
});

describe('funding', () => {
  const at = (fundingRate: number | null, hours = 8) => checkData({ row: watchRow({ fundingRate }), symbol: symbolInfo({ fundingIntervalHours: hours }) });

  it('funding: -0.02 or lower leans long, 0.05 or higher leans short, between is neutral', () => {
    expect(evaluate('funding', at(-0.02))).toEqual({ lean: 'long', text: '−0.020 % / 8h · shorts pay' });
    expect(evaluate('funding', at(-0.031))).toEqual({ lean: 'long', text: '−0.031 % / 8h · shorts pay' });
    expect(evaluate('funding', at(0.05))).toEqual({ lean: 'short', text: '0.050 % / 8h · longs pay' });
    expect(evaluate('funding', at(0.01))).toEqual({ lean: 'neutral', text: '0.010 % / 8h' });
    expect(evaluate('funding', at(-0.019)).lean).toBe('neutral');
  });

  it('funding: thresholds are inputs', () => {
    expect(evaluate('funding', at(0.03), { shortAt: 0.03 }).lean).toBe('short');
    expect(evaluate('funding', at(-0.01), { longAt: -0.01 }).lean).toBe('long');
  });

  it('funding: a 4 h interval is scaled to 8 h', () => {
    expect(evaluate('funding', at(-0.012, 4))).toEqual({ lean: 'long', text: '−0.024 % / 8h · shorts pay' });
    expect(evaluate('funding', at(0.02, 1)).lean).toBe('short');
  });

  it('funding: null rate is n/a', () => {
    expect(evaluate('funding', at(null))).toEqual({ lean: 'na', text: 'n/a · no funding rate' });
    expect(evaluate('funding', checkData({ row: watchRow() }))).toEqual({ lean: 'na', text: 'n/a · no funding rate' });
    expect(evaluate('funding', checkData())).toEqual({ lean: 'na', text: 'n/a · loading' });
  });
});

describe('trend', () => {
  const rising = Array.from({ length: 80 }, (_, i) => 100 + i);
  const falling = Array.from({ length: 80 }, (_, i) => 200 - i);
  const withForming = (closes: number[], forming: number) => [...fromCloses(closes), { t: closes.length * 3600, o: closes.at(-1)!, h: forming, l: forming, c: forming, v: 1 }];

  it("trend: above EMA 50 leans long, below short, with the last closed candle's colour", () => {
    expect(evaluate('trend', checkData({ candles: { '4h': withForming(rising, 180) } }), { tf: '4h' })).toEqual({ lean: 'long', text: 'above EMA 50 · last candle green' });
    expect(evaluate('trend', checkData({ candles: { '1d': withForming(falling, 120) } }), { tf: '1d' })).toEqual({ lean: 'short', text: 'below EMA 50 · last candle red' });
    expect(getCheck('trend')!.label({ tf: '1d', length: 50 })).toBe('Trend D');
    expect(getCheck('trend')!.needs({ tf: '1d', length: 50 })).toEqual([{ kind: 'candles', tf: '1d' }]);
  });

  it('trend: names a flat last candle and the EMA length it used', () => {
    const closes = [...rising.slice(0, -1), rising.at(-2)!];
    expect(evaluate('trend', checkData({ candles: { '4h': withForming(closes, 1) } }), { tf: '4h', length: 20 }).text).toBe('above EMA 20 · last candle flat');
  });

  it('trend: 40 bars is n/a · not enough history; empty candles is n/a', () => {
    expect(evaluate('trend', checkData({ candles: { '4h': fromCloses(rising.slice(0, 40)) } }), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
    expect(evaluate('trend', checkData({ candles: { '4h': [] } }), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · not enough history' });
    expect(evaluate('trend', checkData(), { tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · loading' });
  });

  it('trend: uses the bar before the forming one', () => {
    // The forming bar crashes far below the EMA and is red; the last closed bar is above and green.
    expect(evaluate('trend', checkData({ candles: { '4h': withForming(rising, 1) } }), { tf: '4h' })).toEqual({ lean: 'long', text: 'above EMA 50 · last candle green' });
  });
});
