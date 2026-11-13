import type { IndicatorDef } from './types';

export const volume: IndicatorDef = {
  id: 'volume',
  name: 'Volume',
  short: 'Vol',
  placement: 'pane',
  inputs: [],
  plots: [{ key: 'volume', label: 'Vol', kind: 'histogram', color: '#7c8798' }],
  format: 'volume',
  compute({ candles }) {
    return {
      values: { volume: candles.map((c) => c.v) },
      colors: { volume: candles.map((c) => (c.c >= c.o ? 'up' : 'down')) },
    };
  },
};
