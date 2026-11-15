import type { IndicatorDef } from './types';

/** Accumulation / Distribution: running total of where the close sits in the bar's range, times volume. */
export const accdist: IndicatorDef = {
  id: 'accdist',
  name: 'Accumulation / Distribution',
  short: 'A/D',
  placement: 'pane',
  inputs: [],
  plots: [{ key: 'ad', label: 'A/D', kind: 'line', color: '#3fc1c9' }],
  format: 'volume',
  compute({ candles }) {
    let total = 0;
    return {
      values: {
        ad: candles.map((c) => {
          // A bar with no range (a halted TradFi market, for example) has no location: it adds nothing.
          if (c.h !== c.l) total += (((c.c - c.l) - (c.h - c.c)) / (c.h - c.l)) * c.v;
          return total;
        }),
      },
    };
  },
};
