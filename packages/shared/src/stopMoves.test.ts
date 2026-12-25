import { describe, expect, it } from 'vitest';
import { checkPart, checkStopMove, lastStop, movesInForce, startWalk, stopAt, walkBars, walkPart, type StopMove, type TradeSide } from './journal';
import { journalStats } from './journalStats';
import { doneTrade } from './testTrades';
import type { Candle } from './types';

const MIN = 60_000;
const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
/** `sec` seconds into minute `n`. */
const at = (n: number, sec = 0) => T0 + n * MIN + sec * 1000;
const bar = (n: number, o: number, h: number, l: number, c: number): Candle => ({ t: at(n) / 1000, o, h, l, c, v: 1 });
const move = (n: number, sec: number, from: number, to: number): StopMove => ({ t: at(n, sec), from, to });
const long = (stopMoves: StopMove[] = []) => ({ side: 'long' as TradeSide, entry: 100, t: at(0, 37), stop: 98, target: null as number | null, stopMoves });
const short = (stopMoves: StopMove[] = []) => ({ ...long(stopMoves), side: 'short' as TradeSide, stop: 102 });

describe('checkStopMove', () => {
  it('only tighter, compared with the last stop set; past the entry is allowed', () => {
    expect(checkStopMove(long(), 105, 98.01)).toBeNull();
    expect(checkStopMove(long(), 105, 103)).toBeNull();
    expect(checkStopMove(long(), 105, 97)).toMatch(/only be moved up.*98/);
    expect(checkStopMove(long(), 105, 98)).toMatch(/already at 98/);
    expect(checkStopMove(long([move(1, 0, 98, 99)]), 105, 98.5)).toMatch(/only be moved up.*99/);
    expect(checkStopMove(short(), 95, 101.99)).toBeNull();
    expect(checkStopMove(short(), 95, 97)).toBeNull();
    expect(checkStopMove(short(), 95, 103)).toMatch(/only be moved down.*102/);
    expect(checkStopMove(short([move(1, 0, 102, 101)]), 95, 101.5)).toMatch(/only be moved down.*101/);
  });
  it('not at or beyond the price', () => {
    expect(checkStopMove(long(), 101, 100.99)).toBeNull();
    expect(checkStopMove(long(), 101, 101)).toMatch(/below the price \(101\)/);
    expect(checkStopMove(long(), 101, 102)).toMatch(/below the price/);
    expect(checkStopMove(short(), 99, 99.01)).toBeNull();
    expect(checkStopMove(short(), 99, 99)).toMatch(/above the price \(99\)/);
    expect(checkStopMove(short(), 99, 98)).toMatch(/above the price/);
  });
});

describe('the stop in force', () => {
  it('the old one until the end of the minute of the move, the new one from the next', () => {
    const t = long([move(3, 0, 98, 99), move(3, 59, 99, 99.5), move(5, 10, 99.5, 101)]);
    expect([at(3), at(3, 59.999), at(4), at(5, 59.999), at(6)].map((ms) => stopAt(t, ms))).toEqual([98, 98, 99.5, 99.5, 101]);
    expect(lastStop(t)).toBe(101);
    expect([stopAt(long(), at(9)), lastStop(long())]).toEqual([98, 98]);
  });

  it.each([
    ['long', long([move(1, 20, 98, 99)]), [[100, 101, 98.5, 100], [100, 101, 98.9, 100]], 2, 99],
    ['short', short([move(1, 20, 102, 101)]), [[100, 101.5, 99, 100], [100, 101.1, 99, 100]], 2, 101],
    ['long, the old stop in the minute of the move', long([move(1, 20, 98, 99)]), [[100, 101, 97.9, 100]], 1, 98],
    ['short, the old stop in the minute of the move', short([move(1, 20, 102, 101)]), [[100, 102.1, 99, 100]], 1, 102],
    ['long, past the entry', long([move(1, 20, 98, 102)]), [[100, 104, 100, 103], [103, 104, 101.5, 103]], 2, 102],
    ['short, past the entry', short([move(1, 20, 102, 97)]), [[100, 100, 95, 96], [96, 97.5, 95, 96]], 2, 97],
    ['long, a gap past the moved stop', long([move(1, 20, 98, 102)]), [[100, 104, 100, 103], [101.2, 101.5, 101, 101]], 2, 101.2],
    ['short, a gap past the moved stop', short([move(1, 20, 102, 97)]), [[100, 100, 95, 96], [98.4, 99, 98, 98]], 2, 98.4],
  ] as [string, ReturnType<typeof long>, [number, number, number, number][], number, number][])('candles: %s', (_name, trade, bars, minute, price) => {
    const walk = startWalk(trade);
    walkBars(walk, bars.map((b, i) => bar(i + 1, ...b)));
    expect(walk.exit).toMatchObject({ kind: 'stop', price, t: at(minute + 1) - 1 });
  });

  it('a part of a minute, from its trades or without them, and its fill', () => {
    const t = long([move(1, 20, 98, 99)]);
    const span = (n: number) => ({ from: at(n), to: at(n, 40) });
    const candle = (n: number) => bar(n, 100, 100, 98.5, 100);
    for (const [n, touch] of [[1, null], [2, 'stop']] as const) {
      expect(checkPart(t, span(n), candle(n), [{ t: at(n, 30), price: 98.5 }], null).touch).toBe(touch);
      expect(checkPart(t, span(n), candle(n), null, null)).toMatchObject({ touch, partial: touch !== null });
    }
    const walk = startWalk(t);
    walkPart(walk, { hi: null, lo: null, touch: 'stop', partial: false }, at(3) - 1);
    expect(walk.exit).toMatchObject({ kind: 'stop', price: 99 });
  });
});

describe('moves that counted', () => {
  const moves = [move(1, 5, 98, 99), move(4, 5, 99, 101)];
  const exit = (t: number) => ({ ...doneTrade(1, 1, 0).exit!, t });
  it('those in force before the exit; all of them while the trade is open', () => {
    expect(movesInForce({ stopMoves: moves, exit: null })).toHaveLength(2);
    expect(movesInForce({ stopMoves: moves, exit: exit(at(6) - 1) })).toHaveLength(2);
    // Ended in the minute of the second move: only the first ever held.
    expect(movesInForce({ stopMoves: moves, exit: exit(at(5) - 1) })).toEqual([moves[0]]);
    expect(movesInForce({ stopMoves: moves, exit: exit(at(2) - 1) })).toEqual([]);
  });
  it('statistics: moved and not moved apart, and nothing else changes', () => {
    const trades = [doneTrade(0, 1, 0), doneTrade(1, 3, 0), doneTrade(2, -1, 0)];
    const t = trades[1]!.t;
    const ended = { ...trades[1]!.exit!, t: t + 10 * MIN };
    const moved = trades.map((x, i) =>
      i === 0 ? x : { ...x, exit: ended, stopMoves: [{ t: i === 1 ? t + MIN : ended.t, from: 98, to: 99 }] });
    const got = journalStats(moved, 'paper');
    expect(got.byStopMove.map((g) => [g.key, g.stats.n, g.stats.meanNet])).toEqual([['moved', 1, 3], ['notMoved', 2, 0]]);
    expect({ ...got, byStopMove: null }).toEqual({ ...journalStats(trades, 'paper'), byStopMove: null });
  });
});
