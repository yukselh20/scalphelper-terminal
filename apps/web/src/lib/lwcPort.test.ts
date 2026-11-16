import { formatValue, type AxisFormat } from '@scalphelper/shared';
import type { BarPrice } from 'lightweight-charts';
import { describe, expect, it } from 'vitest';
import { markDiff, toPriceFormat } from './lwcPort';
import type { MarkShape } from './paneEngine';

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
  const mark = (id: string): MarkShape => ({ id, from: { time: 1, value: 1 }, to: { time: 2, value: 2 }, color: '#fff', dashed: false });

  it('markDiff adds new ids, removes missing ids and leaves unchanged ones alone', () => {
    expect(markDiff(['a', 'b'], [mark('b'), mark('c')])).toEqual({ add: [mark('c')], remove: ['a'] });
    expect(markDiff([], [mark('a')])).toEqual({ add: [mark('a')], remove: [] });
    expect(markDiff(['a'], [])).toEqual({ add: [], remove: ['a'] });
    expect(markDiff(['a'], [mark('a')])).toEqual({ add: [], remove: [] });
  });
});
