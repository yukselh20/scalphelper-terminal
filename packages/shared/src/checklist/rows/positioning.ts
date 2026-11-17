import type { Params } from '../../indicators/types';
import { percentile, type RatioKind, type RatioPoint } from '../../overview';
import { missing } from '../missing';
import type { CheckDef, CheckResult } from '../types';

export interface CrowdReading {
  /** Only ever the majority side: more than half long for 'longs', less than half for 'shorts'. */
  side: 'longs' | 'shorts' | 'none';
  /** Percent long. */
  value: number;
  low: number;
  high: number;
}

/**
 * A coin needs two days of hourly points before its own range means anything; a shorter window
 * (`days: 1`) needs all of its own points.
 */
const MIN_HOURLY_POINTS = 48;
const HOUR = 3_600_000;
/** Compared at this precision, so a value equal to a threshold on screen is equal in the test too. */
const round6 = (value: number) => Number(value.toFixed(6));

/**
 * The newest 5m share of longs against the coin's own 1h points of the last `days` days. The
 * majority sets the side and the percentile only confirms it: the longs are crowded when more than
 * half are long and the share is at or above the high percentile, the shorts when less than half are
 * long and it is at or below the low one. A coin that is 70 % long all week is never "crowded short"
 * for dipping under its own p20. The newest 1h point anchors the window, so the reading needs no clock.
 */
export function crowdReading(points5m: RatioPoint[], points1h: RatioPoint[], opts: { highPct: number; lowPct: number; days: number }): CrowdReading | { na: string } {
  const newest = points5m.at(-1);
  if (!newest) return { na: 'no data yet' };
  const anchor = points1h.reduce((max, p) => Math.max(max, p.t), -Infinity);
  const from = anchor - opts.days * 24 * HOUR;
  const values = points1h.filter((p) => p.t > from).map((p) => p.long * 100);
  if (values.length < Math.min(MIN_HOURLY_POINTS, opts.days * 24)) return { na: `not enough history (${values.length} h)` };
  const low = round6(percentile(values, opts.lowPct)!);
  const high = round6(percentile(values, opts.highPct)!);
  const value = round6(newest.long * 100);
  const side = low === high ? 'none' : value > 50 && value >= high ? 'longs' : value < 50 && value <= low ? 'shorts' : 'none';
  return { side, value, low, high };
}

const PERCENTILE_INPUTS = [
  { key: 'highPct', label: 'Crowded long at or above percentile', type: 'int' as const, default: 80, min: 50, max: 99 },
  { key: 'lowPct', label: 'Crowded short at or below percentile', type: 'int' as const, default: 20, min: 1, max: 50 },
  { key: 'days', label: 'Days of hourly history', type: 'int' as const, default: 7, min: 1, max: 7 },
];

export const percentileOpts = (params: Params) => ({ highPct: params.highPct as number, lowPct: params.lowPct as number, days: params.days as number });

/** '61.9 % long · 7d p20 52.1 / p80 61.3'. */
export const crowdText = (r: CrowdReading, params: Params) =>
  `${r.value.toFixed(1)} % long · ${params.days as number}d p${params.lowPct as number} ${r.low.toFixed(1)} / p${params.highPct as number} ${r.high.toFixed(1)}`;

/** A percentile row on one ratio. It leans against the crowd: longs crowded leans short. */
function positioningRow(id: 'longShort' | 'topTraders', ratio: RatioKind, label: string, who: string): CheckDef {
  return {
    id,
    name: label,
    role: 'direction',
    voteGroup: () => 'crowd',
    inputs: PERCENTILE_INPUTS,
    label: () => label,
    needs: () => [
      { kind: 'ratio', ratio, period: '5m' },
      { kind: 'ratio', ratio, period: '1h' },
    ],
    evaluate(data, params): CheckResult {
      const absent = missing(data, { kind: 'ratio', ratio, period: '5m' }) ?? missing(data, { kind: 'ratio', ratio, period: '1h' });
      if (absent) return absent;
      const reading = crowdReading(data.ratios[`${ratio}:5m`]!, data.ratios[`${ratio}:1h`]!, percentileOpts(params));
      if ('na' in reading) return { lean: 'na', text: `n/a · ${reading.na}` };
      const text = crowdText(reading, params);
      if (reading.side === 'longs') return { lean: 'short', text: `${text} · ${who} crowded long` };
      if (reading.side === 'shorts') return { lean: 'long', text: `${text} · ${who} crowded short` };
      return { lean: 'neutral', text };
    },
  };
}

/** Share of accounts net long. */
export const longShort = positioningRow('longShort', 'longShort', 'Long/short', 'accounts');
/** Share of top-trader position size that is long. */
export const topTraders = positioningRow('topTraders', 'topTraders', 'Top traders', 'top traders');
