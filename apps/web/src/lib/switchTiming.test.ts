import { beforeEach, describe, expect, it } from 'vitest';
import { createSwitchTiming } from './switchTiming';

function setup() {
  const clock = { now: 1000 };
  const timing = createSwitchTiming(() => clock.now);
  const at = (ms: number) => (clock.now = 1000 + ms);
  return { timing, at };
}

describe('switchTiming', () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => (ctx = setup()));

  it('records a switch when every pane has painted, timed by the slowest pane', () => {
    const { timing, at } = ctx;
    timing.begin('coin', 'ETHUSDT_PERP', ['a', 'b']);
    at(40);
    timing.paneCandles('a', 'hit');
    expect(timing.records()).toEqual([]);
    at(70);
    timing.paneCandles('b', 'hit');
    expect(timing.records()).toEqual([{ case: 'cached', candlesMs: 70, oiMs: null, panes: 2, symbolId: 'ETHUSDT_PERP', at: expect.any(Number) }]);
  });

  it('calls a coin switch cached only when the server had every pane (a stale OI-style answer counts as cached)', () => {
    const { timing } = ctx;
    timing.begin('coin', 'A', ['a', 'b']);
    timing.paneCandles('a', 'hit');
    timing.paneCandles('b', 'miss');
    timing.begin('coin', 'B', ['a', 'b']);
    timing.paneCandles('a', 'stale');
    timing.paneCandles('b', 'hit');
    timing.begin('coin', 'C', ['a']);
    timing.paneCandles('a', null);
    expect(timing.records().map((r) => r.case)).toEqual(['uncached', 'cached', 'uncached']);
  });

  it('files a tab switch under its own case whatever the server had', () => {
    const { timing } = ctx;
    timing.begin('tab', 'A', ['x', 'y']);
    timing.paneCandles('x', 'hit');
    timing.paneCandles('y', 'miss');
    expect(timing.records()[0]!.case).toBe('tab');
  });

  it('measures OI from the moment the candles were painted', () => {
    const { timing, at } = ctx;
    timing.begin('coin', 'A', ['a', 'b']);
    at(50);
    timing.paneCandles('a', 'hit');
    at(60);
    timing.paneOi('a'); // before the other pane's candles: counts as no delay
    at(80);
    timing.paneCandles('b', 'hit');
    expect(timing.records()[0]!.oiMs).toBeNull();
    at(110);
    timing.paneOi('b');
    expect(timing.records()[0]).toMatchObject({ candlesMs: 80, oiMs: 30 });
    at(900);
    timing.paneOi('b'); // a later refresh does not change the measurement
    expect(timing.records()[0]!.oiMs).toBe(30);
  });

  it('says "left before OI" when the next switch starts before the OI history arrived', () => {
    const { timing, at } = ctx;
    timing.begin('coin', 'A', ['a', 'b']);
    at(50);
    timing.paneCandles('a', 'hit');
    timing.paneCandles('b', 'hit');
    timing.paneOi('a');
    at(80);
    timing.begin('coin', 'B', ['a', 'b']);
    timing.paneOi('b'); // too late: it belongs to the step to B, whose candles are not there yet
    expect(timing.records()[0]).toMatchObject({ symbolId: 'A', oiMs: 'left before OI' });
    at(90);
    timing.paneCandles('a', 'hit');
    timing.paneCandles('b', 'hit');
    expect(timing.records()[1]).toMatchObject({ symbolId: 'B', oiMs: null }); // still waiting
  });

  it('leaves the OI time of a finished switch alone when the next one starts', () => {
    const { timing, at } = ctx;
    timing.begin('coin', 'A', ['a']);
    at(50);
    timing.paneCandles('a', 'hit');
    at(70);
    timing.paneOi('a');
    timing.begin('tab', 'B', ['x']);
    expect(timing.records()[0]!.oiMs).toBe(20);
  });

  it('leaves OI out of the median for a switch left before OI', () => {
    const { timing, at } = ctx;
    timing.begin('coin', 'A', ['a']);
    at(50);
    timing.paneCandles('a', 'hit');
    at(60);
    timing.paneOi('a');
    timing.begin('coin', 'B', ['a']);
    at(100);
    timing.paneCandles('a', 'hit');
    timing.begin('coin', 'C', ['a']);
    expect(timing.summary().cached).toMatchObject({ n: 2, oiMedian: 10 });
  });

  it('discards a switch that was overtaken by the next one', () => {
    const { timing, at } = ctx;
    timing.begin('coin', 'A', ['a', 'b']);
    at(10);
    timing.paneCandles('a', 'hit');
    at(20);
    timing.begin('coin', 'B', ['a', 'b']);
    at(30);
    timing.paneCandles('b', 'hit'); // B's pane b
    at(55);
    timing.paneCandles('a', 'hit');
    expect(timing.records()).toHaveLength(1);
    expect(timing.records()[0]).toMatchObject({ symbolId: 'B', candlesMs: 35 });
  });

  it('ignores reports that belong to no switch, and panes it was not told about', () => {
    const { timing } = ctx;
    timing.paneCandles('a', 'hit');
    timing.paneOi('a');
    timing.begin('coin', 'A', ['a']);
    timing.paneCandles('zzz', 'hit');
    expect(timing.records()).toEqual([]);
    timing.begin('coin', 'B', []);
    expect(timing.records()).toEqual([]);
  });

  it('keeps the last 200', () => {
    const { timing, at } = ctx;
    for (let i = 0; i < 230; i++) {
      at(i * 1000);
      timing.begin('coin', `S${i}`, ['a']);
      at(i * 1000 + 5);
      timing.paneCandles('a', 'hit');
    }
    expect(timing.records()).toHaveLength(200);
    expect(timing.records()[0]!.symbolId).toBe('S30');
  });

  it('summarises last, median and 95th percentile per case', () => {
    const { timing, at } = ctx;
    const durations = Array.from({ length: 20 }, (_, i) => (i + 1) * 10); // 10..200
    let t = 0;
    for (const d of durations) {
      at(t);
      timing.begin('coin', 'A', ['a']);
      at(t + d);
      timing.paneCandles('a', 'hit');
      at(t + d + 7);
      timing.paneOi('a');
      t += 1000;
    }
    at(t);
    timing.begin('tab', 'A', ['a']);
    at(t + 123);
    timing.paneCandles('a', 'miss');
    const summary = timing.summary();
    expect(summary.cached).toEqual({ n: 20, last: 200, median: 105, p95: 190, oiMedian: 7 });
    expect(summary.tab).toEqual({ n: 1, last: 123, median: 123, p95: 123, oiMedian: null });
    expect(summary.uncached).toBeNull();
  });

  it('clears', () => {
    const { timing } = ctx;
    timing.begin('coin', 'A', ['a']);
    timing.paneCandles('a', 'hit');
    timing.clear();
    expect(timing.records()).toEqual([]);
  });
});
