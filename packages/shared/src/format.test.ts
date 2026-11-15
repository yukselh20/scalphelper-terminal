import { describe, expect, it } from 'vitest';
import { decimalsFromTickSize, formatCompact, formatCountdown, formatPct, formatPrice } from './format';

describe('decimalsFromTickSize', () => {
  it('counts significant decimals and ignores trailing zeros', () => {
    expect(decimalsFromTickSize('0.00010000')).toBe(4);
    expect(decimalsFromTickSize('0.10')).toBe(1);
    expect(decimalsFromTickSize('1')).toBe(0);
    expect(decimalsFromTickSize('0.5')).toBe(1);
    expect(decimalsFromTickSize('0.0000001')).toBe(7);
    expect(decimalsFromTickSize('10')).toBe(0);
  });
});

describe('formatPrice', () => {
  it('uses the given decimals and thousands separators', () => {
    expect(formatPrice(73819.1, 1)).toBe('73,819.1');
    expect(formatPrice(0.5602, 4)).toBe('0.5602');
    expect(formatPrice(107.8, 2)).toBe('107.80');
    expect(formatPrice(0.0000123, 7)).toBe('0.0000123');
  });
  it('shows a dash for missing values', () => {
    expect(formatPrice(null, 2)).toBe('–');
  });
});

describe('formatCompact', () => {
  it('abbreviates to three significant digits', () => {
    expect(formatCompact(8168746946)).toBe('8.17B');
    expect(formatCompact(12_100_000_000)).toBe('12.1B');
    expect(formatCompact(524_160_000)).toBe('524M');
    expect(formatCompact(5500)).toBe('5.50K');
    expect(formatCompact(950)).toBe('950');
    expect(formatCompact(1_200_000_000_000)).toBe('1.20T');
    expect(formatCompact(0)).toBe('0');
  });

  it('moves to the next unit instead of printing 1000K', () => {
    expect(formatCompact(999_600)).toBe('1.00M');
    expect(formatCompact(999.7)).toBe('1.00K');
  });

  it('takes the number of significant digits', () => {
    expect(formatCompact(127_412, 4)).toBe('127.4K');
    expect(formatCompact(127_388, 4)).toBe('127.4K');
    expect(formatCompact(18_923_400_000, 4)).toBe('18.92B');
    expect(formatCompact(5500, 4)).toBe('5.500K');
    expect(formatCompact(999_960, 4)).toBe('1.000M');
  });
  it('shows a dash for missing values', () => {
    expect(formatCompact(null)).toBe('–');
  });
});

describe('formatPct', () => {
  it('signs the value', () => {
    expect(formatPct(7.07)).toBe('+7.07%');
    expect(formatPct(-0.55)).toBe('-0.55%');
    expect(formatPct(0)).toBe('0.00%');
    expect(formatPct(0.01, 4)).toBe('+0.0100%');
  });
  it('shows a dash for missing values', () => {
    expect(formatPct(null)).toBe('–');
  });
});

describe('formatCountdown', () => {
  it('formats hours, minutes and seconds', () => {
    expect(formatCountdown(((5 * 60 + 46) * 60 + 26) * 1000)).toBe('05:46:26');
    expect(formatCountdown((52 * 60 + 41) * 1000)).toBe('52:41');
    expect(formatCountdown(999)).toBe('00:00');
  });
  it('shows days for long waits', () => {
    expect(formatCountdown(((3 * 24 + 4) * 60 + 12) * 60 * 1000)).toBe('3d 04:12');
  });
  it('never goes negative', () => {
    expect(formatCountdown(-5)).toBe('00:00');
  });
});
