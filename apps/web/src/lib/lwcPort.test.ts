import { formatValue, type AxisFormat } from '@scalphelper/shared';
import type { BarPrice } from 'lightweight-charts';
import { describe, expect, it } from 'vitest';
import { toPriceFormat } from './lwcPort';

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
