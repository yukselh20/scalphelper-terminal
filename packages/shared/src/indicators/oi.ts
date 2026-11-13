import type { IndicatorDef } from './types';

/** Open interest in coins. History comes from the server; the last bar follows the fast poll. */
export const oi: IndicatorDef = {
  id: 'oi',
  name: 'Open Interest',
  short: 'OI',
  placement: 'pane',
  inputs: [],
  plots: [{ key: 'oi', label: 'OI', kind: 'line', color: '#6aa9ff', width: 2 }],
  needs: ['oi'],
  format: 'volume',
  compute({ candles, oi: series }) {
    return { values: { oi: candles.map((_, i) => series?.[i] ?? null) } };
  },
};
