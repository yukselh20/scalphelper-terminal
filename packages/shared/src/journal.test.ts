import { describe, expect, it } from 'vitest';
import { checkPart, checkStop, finishByHand, fundingComplete, fundingPaid, hasHour, startWalk, tradeResult, validateTradeInput, walkBars, walkPart, type TradeSide } from './journal';
import type { Candle } from './types';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const ENTRY_AT = T0 + 37_000;
const trade = (side: TradeSide = 'long', patch: { stop?: number; target?: number | null } = {}) => ({ side, entry: 100, t: ENTRY_AT, stop: side === 'long' ? 98 : 102, target: null as number | null, ...patch });
/** The nth 1m candle after the entry's minute (1 = the first full one). */
const bar = (n: number, o: number, h: number, l: number, c: number): Candle => ({ t: (T0 + n * MIN) / 1000, o, h, l, c, v: 1 });

const INPUT = { id: 'abcdefgh-1', symbol: 'AUSDT_PERP', side: 'long', mode: 'paper', stop: 98, tags: ['OI'], confidence: 2 };

describe('validateTradeInput', () => {
  it('returns a clean copy without a client time or entry price', () => {
    const got = validateTradeInput({ ...INPUT, tags: [' OI ', 'oi', 'level'], note: ' x ', t: 5, entry: 1 });
    expect(got).toEqual({ ok: true, value: { ...INPUT, target: null, tags: ['OI', 'level'], note: 'x' } });
  });
  it.each([
    [{ stop: undefined }, /stop price/],
    [{ stop: Number.NaN }, /stop price/],
    [{ target: -1 }, /target/],
    [{ tags: [' '] }, /at least one tag/],
    [{ confidence: undefined }, /confidence/],
    [{ confidence: 4 }, /confidence/],
    [{ side: 'up' }, /side/],
    [{ mode: 'demo' }, /mode/],
    [{ note: 'x'.repeat(281) }, /280/],
    [{ id: 'short' }, /id/],
  ])('refuses %o', (patch, error) => {
    expect(validateTradeInput({ ...INPUT, ...patch })).toEqual({ ok: false, error: expect.stringMatching(error) });
  });
});

describe('checkStop', () => {
  it('needs 0.3 % on the losing side', () => {
    expect(checkStop('long', 100, 99.7, null)).toBeNull();
    expect(checkStop('long', 100, 99.701, null)).toMatch(/at least 0.3 %/);
    expect(checkStop('short', 100, 100.3, null)).toBeNull();
    expect(checkStop('long', 100, 101, null)).toMatch(/below/);
    expect(checkStop('short', 100, 99, null)).toMatch(/above/);
    expect(checkStop('long', 100, 49, null)).toMatch(/at most 50/);
  });
  it('needs the target on the winning side', () => {
    expect(checkStop('long', 100, 98, 101)).toBeNull();
    expect(checkStop('long', 100, 98, 99)).toMatch(/above/);
    expect(checkStop('short', 100, 102, 101)).toMatch(/below/);
  });
});

describe('walking a trade', () => {
  it('ignores the candle of the entry minute and exits at the stop', () => {
    const w = startWalk(trade());
    walkBars(w, [bar(0, 97, 120, 90, 100), bar(1, 100, 101, 99, 100.5), bar(2, 100.5, 103, 97.5, 98.5)]);
    // The exit candle's high of 103 may have come after the stop: not counted.
    expect(w.exit).toEqual({ kind: 'stop', t: T0 + 3 * MIN - 1, price: 98, bestPct: expect.closeTo(1), worstPct: expect.closeTo(-2), partial: false });
  });
  it('stop and target in one candle count as the stop', () => {
    const w = startWalk(trade('long', { target: 104 }));
    walkBars(w, [bar(1, 100, 105, 97, 104)]);
    expect(w.exit).toMatchObject({ kind: 'stop', price: 98 });
  });
  it('a gap past the stop fills at the open, a gap past the target at the target', () => {
    const a = startWalk(trade());
    walkBars(a, [bar(1, 95, 96, 94, 95)]);
    expect(a.exit).toMatchObject({ kind: 'stop', price: 95, worstPct: expect.closeTo(-5) });
    const b = startWalk(trade('long', { target: 104 }));
    walkBars(b, [bar(1, 106, 107, 105, 106)]);
    expect(b.exit).toMatchObject({ kind: 'target', price: 104, bestPct: expect.closeTo(4) });
  });
  it('mirrors for a short', () => {
    const w = startWalk(trade('short', { target: 95 }));
    walkBars(w, [bar(1, 100, 101, 96, 97), bar(2, 97, 97, 94.9, 95)]);
    expect(w.exit).toMatchObject({ kind: 'target', price: 95, bestPct: expect.closeTo(5), worstPct: expect.closeTo(-1) });
    const s = startWalk(trade('short'));
    walkBars(s, [bar(1, 100, 102, 100, 101)]);
    expect(s.exit).toMatchObject({ kind: 'stop', price: 102 });
  });
  it('a part of a minute, from its trades: the first touch counts, and only inside the part', () => {
    const t = trade('long', { target: 104 });
    const candle = bar(0, 97, 105, 90, 100);
    const at = (...list: [number, number][]) => list.map(([sec, price]) => ({ t: T0 + sec * 1000, price }));
    const from = ENTRY_AT;
    const to = T0 + MIN - 1;
    expect(checkPart(t, { from, to }, candle, at([10, 97], [40, 101], [45, 99], [70, 90]), null)).toEqual({ hi: 101, lo: 99, touch: null, partial: false });
    expect(checkPart(t, { from, to }, candle, at([40, 105], [45, 90]), null)).toMatchObject({ touch: 'target' });
    expect(checkPart(t, { from, to }, candle, at([40, 101], [45, 90], [50, 110]), null)).toEqual({ hi: 101, lo: 101, touch: 'stop', partial: false });
    // No trades any more.
    expect(checkPart(t, { from, to }, candle, null, null)).toMatchObject({ touch: 'stop', partial: true });
    expect(checkPart(t, { from, to }, bar(0, 100, 105, 99, 100), null, null)).toMatchObject({ touch: null, partial: true });
    expect(checkPart(t, { from, to }, bar(0, 100, 101, 99, 100), null, null)).toEqual({ hi: null, lo: null, touch: null, partial: false });
    expect(checkPart(t, { from, to }, candle, null, { kind: 'target', t: from + 5 })).toMatchObject({ touch: 'target', partial: true });
    expect(checkPart(t, { from, to }, candle, null, { kind: 'target', t: to + 5 })).toMatchObject({ touch: 'stop', partial: true });
  });
  it('an exit in a part of a minute fills at the stop or target, with the moves up to it', () => {
    const w = startWalk(trade());
    walkPart(w, { hi: 101, lo: 99.5, touch: 'stop', partial: true }, T0 + MIN - 1);
    expect(w.exit).toEqual({ kind: 'stop', price: 98, t: T0 + MIN - 1, bestPct: expect.closeTo(1), worstPct: expect.closeTo(-2), partial: true });
    const p = startWalk(trade());
    walkPart(p, { hi: null, lo: null, touch: null, partial: false }, T0 + MIN - 1);
    finishByHand(p, T0 + 5 * MIN, 101);
    expect(p.exit).toMatchObject({ kind: 'manual', price: 101, bestPct: expect.closeTo(1), worstPct: 0, partial: false });
  });
  it('ends after 24 h at the last close inside them, in one go or in pieces', () => {
    const bars = Array.from({ length: 1441 }, (_, i) => bar(i + 1, 100, 100.5, 99.5, 100 + i / 1441));
    const whole = startWalk(trade());
    walkBars(whole, bars);
    const pieces = startWalk(trade());
    for (let i = 0; i < bars.length; i += 100) walkBars(pieces, bars.slice(Math.max(0, i - 3), i + 100));
    expect(whole.exit).toMatchObject({ kind: 'time', t: ENTRY_AT + 1440 * MIN, price: bars[1438]!.c });
    expect(pieces.exit).toEqual(whole.exit);
  });
  it('stops at a hole: later candles wait for the missing one, also at the end', () => {
    const w = startWalk(trade());
    walkBars(w, [bar(1, 100, 100, 99, 99.4), bar(3, 100, 100, 90, 95)]);
    expect(w).toMatchObject({ exit: null, nextMs: T0 + 2 * MIN });
    walkBars(w, [bar(1500, 100, 100, 100, 100)]);
    expect(w.exit).toBeNull();
    walkBars(w, [bar(2, 100, 101, 97, 99), bar(3, 100, 100, 90, 95)]);
    expect(w.exit).toMatchObject({ kind: 'stop', price: 98, t: T0 + 3 * MIN - 1 });
  });
  it('a delisted coin exits at the last candle before its delisting, once all are there', () => {
    const w = startWalk(trade());
    const until = { delistedAt: T0 + 3 * MIN };
    walkBars(w, [bar(1, 100, 100, 99, 99.4)], until);
    expect(w.exit).toBeNull();
    walkBars(w, [bar(2, 99.4, 99.6, 99, 99.5), bar(3, 90, 90, 90, 90)], until);
    expect(w.exit).toMatchObject({ kind: 'delisted', price: 99.5, t: T0 + 3 * MIN - 1 });
  });
  it('an exit is final', () => {
    const w = startWalk(trade());
    walkBars(w, [bar(1, 100, 100, 97, 99)]);
    const first = w.exit;
    finishByHand(w, T0 + 9 * MIN, 120);
    walkBars(w, [bar(2, 99, 120, 90, 100)]);
    expect(w.exit).toBe(first);
  });
});

describe('results', () => {
  it('funding: paid by the side, only settlements after the entry and up to the exit, on their minute', () => {
    const rates = [{ t: T0, rate: 1 }, { t: T0 + 15, rate: 0.01 }, { t: T0 + 60 * MIN + 15, rate: 0.02 }];
    expect(fundingPaid('long', rates, T0, T0 + 60 * MIN)).toBeCloseTo(0.02);
    expect(fundingPaid('short', rates, T0, T0 + 60 * MIN)).toBeCloseTo(-0.02);
    expect(fundingPaid('long', rates, T0, T0 + 60 * MIN - 1)).toBe(0);
    expect(hasHour(T0, T0 + 60 * MIN - 1)).toBe(false);
    expect(hasHour(T0, T0 + 60 * MIN)).toBe(true);
    expect(hasHour(T0 + 1, T0 + 5 * MIN)).toBe(false);
  });
  it('funding is complete with every settlement of the interval, or with a later one when the interval is not certain', () => {
    const at = (h: number) => T0 + h * 60 * MIN;
    const r = (...hours: number[]) => hours.map((h) => ({ t: at(h) + 9, rate: 0.01 }));
    // T0 is 10:00. Of (10:00, 21:30]: 12, 16 and 20 for 4 h; only 16 for 8 h.
    const to = at(11.5);
    expect(fundingComplete(r(2, 6, 10), T0, to, 4)).toBe(true);
    expect(fundingComplete(r(2, 10), T0, to, 4)).toBe(false);
    expect(fundingComplete(r(6), T0, to, 8)).toBe(true);
    expect(fundingComplete([], T0, to, 8)).toBe(false);
    expect(fundingComplete(r(6), T0, to, null)).toBe(false);
    expect(fundingComplete(r(6, 14), T0, to, null)).toBe(true);
    expect(fundingComplete([], T0, at(5), 8)).toBe(true);
    expect(fundingComplete([], T0, T0 + 59 * MIN, null)).toBe(true);
  });
  it('net after 0.14 % and funding, R by the stop distance, BTC signed by the side', () => {
    const long = tradeResult({ side: 'long', entry: 100, btcEntry: 50_000, stopPct: 2 }, 98, 50_500, 0.01);
    expect(long.netPct).toBeCloseTo(-2.15);
    expect(long.r).toBeCloseTo(-1.075);
    expect(long.btcPct).toBeCloseTo(1);
    const short = tradeResult({ side: 'short', entry: 100, btcEntry: 50_000, stopPct: 2 }, 98, 50_500, -0.01);
    expect(short.netPct).toBeCloseTo(1.87);
    expect(tradeResult({ side: 'long', entry: 100, btcEntry: 50_000, stopPct: 4 }, 102, 50_000, 0).r).toBeCloseTo(0.465);
    expect(short.btcPct).toBeCloseTo(-1);
  });
});
