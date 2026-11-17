import { missing } from '../missing';
import type { CheckDef } from '../types';

const round6 = (value: number) => Number(value.toFixed(6));

/** '1h', '15 min': the span of `points` five-minute points. */
export function exposureSpan(points: number): string {
  const minutes = points * 5;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes} min`;
}

/** Long-side share of taker volume over the newest points: a reading, never a lean. */
export const exposure: CheckDef = {
  id: 'exposure',
  name: 'Exposure',
  role: 'condition',
  inputs: [{ key: 'points', label: '5-minute points summed', type: 'int', default: 12, min: 1, max: 288 }],
  label: () => 'Exposure',
  needs: () => [{ kind: 'ratio', ratio: 'exposure', period: '5m' }],
  evaluate(data, params) {
    const absent = missing(data, { kind: 'ratio', ratio: 'exposure', period: '5m' });
    if (absent) return absent;
    const used = data.ratios['exposure:5m']!.slice(-(params.points as number));
    if (used.length === 0) return { lean: 'na', text: 'n/a · no data yet' };
    const long = used.reduce((sum, p) => sum + p.long, 0);
    const short = used.reduce((sum, p) => sum + p.short, 0);
    if (!(long + short > 0)) return { lean: 'na', text: 'n/a · no volume' };
    const share = round6((long / (long + short)) * 100);
    const side = share >= 55 ? 'long-side heavy' : share <= 45 ? 'short-side heavy' : 'balanced';
    return { lean: 'neutral', text: `${share.toFixed(1)} % long-side over ${exposureSpan(used.length)} · ${side}` };
  },
};
