import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { longShare, parseFunding, parseKlines, parseMetrics, toMs } from './parse';
import { unzipSingle } from './zip';

const KLINE_HEADER = 'open_time,open,high,low,close,volume,close_time,quote_volume,count,taker_buy_volume,taker_buy_quote_volume,ignore';
const k = (openMs: number, o: number, h: number, l: number, c: number, v: number, qv: number) => `${openMs},${o},${h},${l},${c},${v},${openMs + 899_999},${qv},10,1,1,0`;
const T0 = Date.UTC(2025, 0, 1);
const ROWS = [k(T0, 1, 2, 0.5, 1.5, 100, 150), k(T0 + 900_000, 1.5, 1.6, 1.4, 1.55, 50, 77.5)];

describe('parseKlines', () => {
  it('reads files with and without a header the same', () => {
    const plain = parseKlines(ROWS.join('\n'));
    const headed = parseKlines([KLINE_HEADER, ...ROWS].join('\n') + '\n');
    expect(headed).toEqual(plain);
    expect(Array.from(plain.openMs)).toEqual([T0, T0 + 900_000]);
    expect(plain.qv[1]).toBe(77.5);
    expect(plain.h[0]).toBe(2);
  });

  it('reads microsecond open times as milliseconds', () => {
    const cols = parseKlines(`1735689600000000,1,2,0.5,1.5,100,1735690499999999,150,10,1,1,0`);
    expect(cols.openMs[0]).toBe(1735689600000);
  });

  it('drops duplicate open times and sorts', () => {
    const cols = parseKlines([ROWS[1], ROWS[0], ROWS[0]].join('\r\n'));
    expect(Array.from(cols.openMs)).toEqual([T0, T0 + 900_000]);
  });
});

describe('parseMetrics', () => {
  const HEADER = 'create_time,symbol,sum_open_interest,sum_open_interest_value,count_toptrader_long_short_ratio,sum_toptrader_long_short_ratio,count_long_short_ratio,sum_taker_long_short_vol_ratio';
  it('reads a row as UTC time and numbers', () => {
    const m = parseMetrics(`${HEADER}\n2025-06-01 00:05:00,BTCUSDT,83584.794,8734318426.221,1.2314665,1.562931,1.18671018,1.164372\n`);
    expect(m.tMs[0]).toBe(Date.UTC(2025, 5, 1, 0, 5));
    expect(m.accRatio[0]).toBe(1.18671018);
    expect(m.oi[0]).toBe(83584.794);
    expect(m.oiValue[0]).toBe(8734318426.221);
    expect(m.taker[0]).toBe(1.164372);
  });

  it('an empty field is NaN, never zero', () => {
    const m = parseMetrics(`${HEADER}\n2025-06-01 00:05:00,BTCUSDT,83584.794,8734318426.221,1.2314665,1.562931,,1.164372`);
    expect(Number.isNaN(m.accRatio[0])).toBe(true);
  });
});

describe('parseFunding', () => {
  it('reads settlement time and rate', () => {
    const rows = parseFunding('calc_time,funding_interval_hours,last_funding_rate\n1735689600000,8,-0.00012\n');
    expect(rows).toEqual([{ tMs: 1735689600000, rate: -0.00012 }]);
  });
});

describe('longShare', () => {
  it('rounds to 4 decimals as the live API does', () => {
    expect(longShare(1.18671018)).toBe(0.5427);
    expect(longShare(3.04944691)).toBe(0.7531);
  });
});

describe('toMs', () => {
  it('keeps milliseconds, converts microseconds', () => {
    expect(toMs(1735689600000)).toBe(1735689600000);
    expect(toMs(1735689600000123)).toBe(1735689600000);
  });
});

describe('unzipSingle', () => {
  it('returns the text of the one entry', () => {
    const zip = zipSync({ 'BTCUSDT-15m-2025-01.csv': strToU8(ROWS.join('\n')) });
    expect(unzipSingle(zip)).toBe(ROWS.join('\n'));
  });
});
