import { describe, expect, it } from 'vitest';
import { symbolKind } from './symbolKind';

describe('symbolKind', () => {
  it('TradFi by contract type or by the TradFi underlying sub-type', () => {
    expect(symbolKind({ contractType: 'TRADIFI_PERPETUAL', underlyingType: 'COMMODITY', underlyingSubType: ['TradFi'] })).toBe('tradfi');
    expect(symbolKind({ contractType: 'TRADIFI_PERPETUAL', underlyingSubType: [] })).toBe('tradfi');
    expect(symbolKind({ contractType: 'PERPETUAL', underlyingSubType: ['Pre-IPO', 'TradFi'] })).toBe('tradfi');
  });

  it('crypto otherwise, including index perpetuals and symbols Binance no longer lists', () => {
    expect(symbolKind({ contractType: 'PERPETUAL', underlyingType: 'COIN', underlyingSubType: ['Layer-1'] })).toBe('crypto');
    expect(symbolKind({ contractType: 'PERPETUAL', underlyingType: 'INDEX', underlyingSubType: [] })).toBe('crypto');
    expect(symbolKind(undefined)).toBe('crypto');
    expect(symbolKind({ contractType: 'PERPETUAL', underlyingSubType: 'TradFi' })).toBe('crypto');
  });
});
