import { formatValue, type AxisFormat } from '@scalphelper/shared';
import type { BarPrice } from 'lightweight-charts';
import { describe, expect, it, vi } from 'vitest';
import { markDiff, syncCrosshair, toPriceFormat } from './lwcPort';
import type { MarkShape, Point } from './paneEngine';

describe('toPriceFormat', () => {
  it('writes prices on the axis as the legend does, with the thousands separator', () => {
    const format: AxisFormat = { type: 'price', precision: 2, minMove: 0.01 };
    const axis = toPriceFormat(format);
    if (axis.type !== 'custom') throw new Error(`expected a custom format, got ${axis.type}`);
    expect(axis.minMove).toBe(0.01);
    const formatter = (value: number) => axis.formatter(value as BarPrice);
    expect(formatter(96432.1)).toBe('96,432.10');
    expect(formatter(0.000123)).toBe(formatValue(format, 0.000123));
  });
});

describe('markDiff', () => {
  const mark = (id: string, value = 1): MarkShape => ({ id, from: { time: 1, value }, to: { time: 2, value: 2 }, color: '#fff', dashed: false });

  it('markDiff adds new ids, removes missing ids and leaves unchanged ones alone', () => {
    expect(markDiff([mark('a'), mark('b')], [mark('b'), mark('c')])).toEqual({ add: [mark('c')], remove: ['a'] });
    expect(markDiff([], [mark('a')])).toEqual({ add: [mark('a')], remove: [] });
    expect(markDiff([mark('a')], [])).toEqual({ add: [], remove: ['a'] });
    expect(markDiff([mark('a')], [mark('a')])).toEqual({ add: [], remove: [] });
  });

  it('markDiff replaces a mark whose id is unchanged but whose values changed', () => {
    expect(markDiff([mark('a', 1)], [mark('a', 5)])).toEqual({ add: [mark('a', 5)], remove: [] });
  });
});

describe('syncCrosshair', () => {
  const bars: Point[] = [1000, 2000, 3000].map((time) => ({ time, open: 1, high: 2, low: 0.5, close: 1.5 }));
  /** Like lightweight-charts: placing the crosshair throws when the pane's price scale has no first value. */
  const setup = (opts: { points?: Point[]; scaleEmpty?: boolean } = {}) => {
    const api = { priceToCoordinate: vi.fn((_: number) => (opts.scaleEmpty ? null : 100)) };
    const chart = {
      setCrosshairPosition: vi.fn((price: number) => {
        if (api.priceToCoordinate(price) === null) throw new Error('Value is null');
      }),
      clearCrosshairPosition: vi.fn(),
    };
    return { chart, candles: { api, points: opts.points ?? bars } };
  };

  it('places the crosshair on the candle series at a bar the pane has', () => {
    const { chart, candles } = setup();
    syncCrosshair(chart, candles, 2000, 1.5);
    expect(chart.setCrosshairPosition).toHaveBeenCalledWith(1.5, 2000, candles.api);
    expect(chart.clearCrosshairPosition).not.toHaveBeenCalled();
  });

  it('clears the crosshair when the pane has no bar at that time', () => {
    const { chart, candles } = setup();
    expect(() => syncCrosshair(chart, candles, 2500, 1.5)).not.toThrow();
    expect(chart.setCrosshairPosition).not.toHaveBeenCalled();
    expect(chart.clearCrosshairPosition).toHaveBeenCalled();
  });

  it('does not throw for a pane without data or without a visible bar', () => {
    for (const s of [setup({ points: [] }), setup({ scaleEmpty: true })]) {
      expect(() => syncCrosshair(s.chart, s.candles, 2000, 1.5)).not.toThrow();
      expect(s.chart.clearCrosshairPosition).toHaveBeenCalled();
    }
  });

  it('clears the crosshair without a candle series or without a time', () => {
    const { chart, candles } = setup();
    syncCrosshair(chart, null, 2000, 1.5);
    syncCrosshair(chart, candles, null, null);
    expect(chart.setCrosshairPosition).not.toHaveBeenCalled();
    expect(chart.clearCrosshairPosition).toHaveBeenCalledTimes(2);
  });
});
