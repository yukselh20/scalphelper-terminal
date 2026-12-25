import { axisFormat, type TradeView } from '@scalphelper/shared';
import { describe, expect, it, vi } from 'vitest';
import { doneTrade } from '../../../../packages/shared/src/testTrades';
import { createStopDrag, stopLinesFor, type StopDragDeps } from './stopLines';

const COIN = 'AUSDT_PERP';
const FORMAT = axisFormat('price', { priceDecimals: 2, qtyDecimals: 0 });
const open = (i: number, patch: Partial<TradeView> = {}) => doneTrade(i, 0, 0, { exit: null, result: null, ...patch });

describe('stopLinesFor', () => {
  it("the last stop of each of the coin's open trades, real and paper", () => {
    const trades = [
      open(1),
      open(2, { mode: 'real', side: 'short', stop: 102, stopMoves: [{ t: 1, from: 102, to: 101 }, { t: 2, from: 101, to: 99.5 }] }),
      open(3, { symbol: 'BUSDT_PERP' }),
      open(4, { closeAskedAt: 5 }),
      open(5, { voidAskedAt: 5 }),
      open(6, { void: { t: 1, reason: 'x' } }),
      doneTrade(7, 1, 0),
    ];
    expect(stopLinesFor(COIN, trades, FORMAT)).toEqual([
      { id: 'stop:trade-1', price: 98, label: 'paper long stop 98.00', kind: 'stop' },
      { id: 'stop:trade-2', price: 99.5, label: 'real short stop 99.50', kind: 'stop' },
    ]);
  });
});

/** Prices map to y = 1000 - price * 10 (98 at y 20). */
function setup(move: StopDragDeps['moveStop'] = vi.fn(async () => {})) {
  const previews = new Map<string, number>();
  const toasts: string[] = [];
  const deps: StopDragDeps = {
    symbol: () => COIN,
    format: () => FORMAT,
    lines: () => stopLinesFor(COIN, [open(1)], FORMAT),
    yOf: (p) => 1000 - p * 10,
    priceAt: (y) => (1000 - y) / 10,
    preview: (id, p) => void (p === null ? previews.delete(id) : previews.set(id, p)),
    moveStop: move,
    toast: (text) => void toasts.push(text),
  };
  return { drag: createStopDrag(deps), deps, previews, toasts };
}

describe('dragging a stop line', () => {
  it('moves on screen, and sends the rounded price once on release', async () => {
    const { drag, deps, previews } = setup();
    expect([drag.near(23), drag.near(30), drag.down(30)]).toEqual([true, false, false]);
    expect(drag.down(21)).toBe(true);
    drag.move(12);
    drag.move(9.876);
    expect(previews.get('trade-1')).toBe(99.01);
    expect(deps.moveStop).not.toHaveBeenCalled();
    expect(drag.dragging()).toBe(true);
    await drag.up();
    expect(vi.mocked(deps.moveStop).mock.calls).toEqual([['trade-1', 99.01]]);
    expect([previews.size, drag.dragging()]).toEqual([0, false]);
  });

  it('a press without a move, a return to the same price, or another coin at the release sends nothing', async () => {
    const { drag, deps, previews } = setup();
    drag.down(20);
    await drag.up();
    drag.down(20);
    drag.move(10);
    drag.move(20);
    await drag.up();
    drag.down(20);
    drag.move(10);
    deps.symbol = () => 'BUSDT_PERP';
    await drag.up();
    expect(deps.moveStop).not.toHaveBeenCalled();
    expect(previews.size).toBe(0);
  });

  it('a refused move puts the line back and says why', async () => {
    const { drag, previews, toasts } = setup(vi.fn(async () => Promise.reject(new Error('The stop of a long can only be moved up, from 98'))));
    drag.down(20);
    drag.move(40);
    await drag.up();
    expect(previews.size).toBe(0);
    expect(toasts).toEqual(['Stop not moved: The stop of a long can only be moved up, from 98']);
  });
});
