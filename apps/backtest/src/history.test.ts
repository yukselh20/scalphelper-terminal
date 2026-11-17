import { describe, expect, it } from 'vitest';
import { CoinHistory, DIV_BARS, RATIO_1H, RATIO_5M, lastClosedOpen } from './history';
import type { KlineCols, MetricsCols } from './parse';
import { byMonth, cols, series15m } from './testKlines';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const H4 = 4 * HOUR;

/** 4h bars from `start` with close = 100 + i; 15m bars over the same span with high = 1000 + index. */
function klineHistory(start: number, n4h: number) {
  const k4 = cols(Array.from({ length: n4h }, (_, i) => ({ t: start + i * H4, o: 100 + i, c: 100 + i })));
  const m15 = series15m(start, n4h * 16, (i) => ({ o: 1, c: 1, h: 1000 + i, l: 0.5 }));
  return new CoinHistory({
    klines: (_b, tf, month) => (tf === '4h' ? byMonth(k4)(month) : null),
    m15: (_b, month) => byMonth(m15)(month),
    metrics: () => null,
  });
}

/** Metrics rows every 5 minutes for the given days (YYYY-MM-DD), ratio from `f(t)`; days in `skip` are absent. */
function metricsHistory(days: string[], f: (t: number) => number, skip = new Set<string>()) {
  const byDay = (day: string): MetricsCols | null => {
    if (skip.has(day) || !days.includes(day)) return null;
    const start = Date.parse(`${day}T00:00:00Z`);
    const n = 288;
    const m: MetricsCols = { tMs: new Float64Array(n), oi: new Float64Array(n), oiValue: new Float64Array(n), accRatio: new Float64Array(n), taker: new Float64Array(n) };
    for (let k = 0; k < n; k++) {
      const t = start + k * 5 * MIN;
      m.tMs[k] = t;
      m.oi[k] = 1000 + k;
      m.oiValue[k] = 0;
      m.accRatio[k] = f(t);
      m.taker[k] = k % 2 === 0 ? 1 : NaN;
    }
    return m;
  };
  return new CoinHistory({ klines: () => null, m15: () => null, metrics: (_b, day) => byDay(day) });
}
const dayList = (from: string, n: number) => Array.from({ length: n }, (_, k) => new Date(Date.parse(`${from}T00:00:00Z`) + k * DAY).toISOString().slice(0, 10));

describe('candlesAt', () => {
  const start = Date.UTC(2023, 0, 1);
  it('ends with the forming bar built from closed 15m bars only', () => {
    const h = klineHistory(start, 200);
    const T = start + 50 * H4 + 2 * HOUR + 15 * MIN; // 14:15 on a 12:00 bar
    const c = h.candlesAt('AUSDT', '4h', T)!;
    const forming = c.at(-1)!;
    expect(forming.t).toBe((start + 50 * H4) / 1000);
    // 15m bars opened 12:00 … 14:00 are 50*16 … 50*16+8; the 14:15 bar is not used.
    expect(forming.h).toBe(1000 + 50 * 16 + 8);
    expect(c.at(-2)!.t).toBe((start + 49 * H4) / 1000);
    expect(c.at(-2)!.c).toBe(149);
  });

  it('holds at most 499 bars, across months', () => {
    const h = klineHistory(start, 700);
    const c = h.candlesAt('AUSDT', '4h', start + 650 * H4 + 15 * MIN)!;
    expect(c).toHaveLength(DIV_BARS);
    expect(c.at(-2)!.c).toBe(100 + 649);
  });

  it('a forming bar with no 15m bar yet repeats the last close', () => {
    const h = klineHistory(start, 60);
    const c = h.candlesAt('AUSDT', '4h', start + 50 * H4)!;
    expect(c.at(-1)).toMatchObject({ t: (start + 50 * H4) / 1000, o: 149, h: 149, l: 149, c: 149 });
  });

  it('lastClosedOpen is the open of the last closed bar', () => {
    expect(lastClosedOpen('4h', start + 50 * H4 + 15 * MIN)).toBe(start + 49 * H4);
  });
});

describe('ratiosAt', () => {
  const days = dayList('2023-03-01', 10);
  const T = Date.parse('2023-03-09T12:00:00Z');

  it('uses only rows 5 minutes old or older', () => {
    const h = metricsHistory(days, () => 1);
    const { p5m } = h.ratiosAt('AUSDT', T);
    expect(p5m.at(-1)!.t).toBe(T - 5 * MIN);
    expect(p5m).toHaveLength(RATIO_5M);
  });

  it('a row 4 minutes old is not used', () => {
    // A row at T − 4 min does not exist on the 5-minute grid, so shift T by one minute.
    const h = metricsHistory(days, () => 1);
    expect(h.ratiosAt('AUSDT', T + MIN).p5m.at(-1)!.t).toBe(T - 5 * MIN);
  });

  it('hourly points are the full-hour rows, at most 168, as long shares rounded to 4 decimals', () => {
    const h = metricsHistory(days, () => 3.04944691);
    const { p1h } = h.ratiosAt('AUSDT', T);
    expect(p1h).toHaveLength(RATIO_1H);
    expect(p1h.every((p) => p.t % HOUR === 0)).toBe(true);
    expect(p1h.at(-1)!.t).toBe(T - HOUR);
    expect(p1h[0]!.long).toBe(0.7531);
  });

  it('a missing day leaves a hole: no filler points', () => {
    const h = metricsHistory(days, () => 1, new Set(['2023-03-05']));
    const T2 = Date.parse('2023-03-09T00:05:00Z');
    const { p1h } = h.ratiosAt('AUSDT', T2);
    expect(p1h.some((p) => new Date(p.t).toISOString().startsWith('2023-03-05'))).toBe(false);
    expect(p1h).toHaveLength(168 - 24);
  });

  it('a row with an empty ratio is skipped', () => {
    const h = metricsHistory(days, (t) => (t === T - 5 * MIN ? NaN : 1));
    expect(h.ratiosAt('AUSDT', T).p5m.at(-1)!.t).toBe(T - 10 * MIN);
  });
});

describe('metricsAt', () => {
  it('reads OI now and 24h ago, and the 1h taker mean of finite values', () => {
    const days = dayList('2023-03-01', 3);
    const h = metricsHistory(days, () => 1);
    const T = Date.parse('2023-03-02T12:00:00Z');
    const m = h.metricsAt('AUSDT', T);
    // Row index within its day: 11:55 is k = 143; 24h earlier the same k on the day before.
    expect(m.oiNow).toBe(1000 + 143);
    expect(m.oi24hAgo).toBe(1000 + 143);
    expect(m.takerMean1h).toBe(1);
  });

  it('no metrics at all gives nulls, never zeros', () => {
    const h = metricsHistory([], () => 1);
    expect(h.metricsAt('AUSDT', Date.UTC(2023, 2, 2))).toEqual({ oiNow: null, oi24hAgo: null, takerMean1h: null });
  });
});
