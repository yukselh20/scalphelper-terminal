import { axisFormat } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { tradeItemAt } from './journalMenu';

const F = axisFormat('price', { priceDecimals: 2, qtyDecimals: 0 });

describe('tradeItemAt', () => {
  it('a price below the last is the stop of a long, above it of a short', () => {
    expect(tradeItemAt(98.004, 100, F)).toEqual({ side: 'long', stop: 98, text: 'Log long, stop 98.00' });
    expect(tradeItemAt(103.5, 100, F)).toEqual({ side: 'short', stop: 103.5, text: 'Log short, stop 103.50' });
  });
  it('nothing within 0.3 % of the price, beyond 50 %, or without a price', () => {
    expect(tradeItemAt(99.8, 100, F)).toBeNull();
    expect(tradeItemAt(40, 100, F)).toBeNull();
    expect(tradeItemAt(98, null, F)).toBeNull();
    expect(tradeItemAt(null, 100, F)).toBeNull();
  });
});
