import type { Need } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { OiLimitError } from './candleCache';
import { emptyCheckData, loadCheckData, type CheckSources } from './checkLoader';

const NEEDS: Need[] = [{ kind: 'candles', tf: '4h' }, { kind: 'oi', tf: '4h' }, { kind: 'ratio', ratio: 'longShort', period: '5m' }];

describe('loadCheckData', () => {
  it('a part held back by the Binance limit says so; any other failure is no data', async () => {
    const fail = (err: Error) => async () => {
      throw err;
    };
    const sources: CheckSources = {
      funding: { samples: () => [] },
      candles: { candles: fail(new Error('down')) },
      oi: { oiHistory: fail(new OiLimitError(1000)) },
      ratios: { series: fail(new OiLimitError(1000)) },
    };
    const data = emptyCheckData({ row: null, symbol: null });
    await loadCheckData(sources, 'AUSDT_PERP', NEEDS, data, {});
    expect(data.reasons).toEqual({ 'candles:4h': 'no data', 'oi:4h': 'waiting for Binance limit', 'ratio:longShort:5m': 'waiting for Binance limit' });
  });
});
