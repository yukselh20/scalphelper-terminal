import { ALERT_DEFAULTS, type SetupParams } from '@scalphelper/shared';

export type CondNo = 1 | 2 | 3 | 4 | 5;

/** One replayed rule: live parameters plus conditions treated as always held. */
export interface Variant {
  id: string;
  group: 'full' | 'baseline' | 'ablation' | 'grid';
  side: 'long' | 'short';
  params: SetupParams;
  cooldownMs: number;
  assume: CondNo[];
  /** Short-list cap (and admissions per 5 minutes); Infinity for drop1. */
  cap: number;
}

export interface GridSpec {
  topN: number[];
  volume: { name: string; maxRank: number; minVolUsd: number }[];
  percentile: boolean[];
  divTf: ('4h' | '1h')[];
  hidden: boolean[];
}

export const DEFAULT_GRID: GridSpec = {
  topN: [5, 10, 20],
  volume: [
    { name: 'strict', maxRank: 15, minVolUsd: 100e6 },
    { name: 'default', maxRank: 30, minVolUsd: 50e6 },
    { name: 'loose', maxRank: 50, minVolUsd: 20e6 },
  ],
  percentile: [true, false],
  divTf: ['4h', '1h'],
  hidden: [true, false],
};

const COOLDOWN_MS = 4 * 3_600_000;

/** full, baseline, drop1…drop5 and the grid, all on the live defaults for `side` unless varied. */
export function variantsFor(side: 'long' | 'short', grid: GridSpec): Variant[] {
  const base: SetupParams = { ...ALERT_DEFAULTS.setup, side };
  const make = (id: string, group: Variant['group'], params: SetupParams, assume: CondNo[], cap = params.shortlistCap): Variant => ({ id, group, side, params, cooldownMs: COOLDOWN_MS, assume, cap });
  const out: Variant[] = [make('full', 'full', base, []), make('baseline', 'baseline', base, [3, 4, 5])];
  for (const k of [1, 2, 3, 4, 5] as const) out.push(make(`drop${k}`, 'ablation', base, [k], k === 1 ? Infinity : base.shortlistCap));
  for (const topN of grid.topN)
    for (const vol of grid.volume)
      for (const pct of grid.percentile)
        for (const tf of grid.divTf)
          for (const hidden of grid.hidden) {
            const id = `grid:n${topN}-v${vol.name}-p${pct ? 1 : 0}-${tf}-h${hidden ? 1 : 0}`;
            out.push(make(id, 'grid', { ...base, topN, maxRank: vol.maxRank, minVolUsd: vol.minVolUsd, confirmPercentile: pct, divTf: tf, hidden }, []));
          }
  return out;
}
