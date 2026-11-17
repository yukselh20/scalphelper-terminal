import { missing } from '../missing';
import type { CheckDef } from '../types';

/** '−0.031 %': three decimals, with a real minus sign. */
const pct = (value: number) => `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)} %`;

/**
 * The rate as Binance charges it first, then the 8 h figure: '−0.104 % / 1h (−0.832 % / 8h)', or
 * '0.010 % / 8h' for an 8 h coin. `rate` in percent.
 */
export function fundingText(rate: number, hours: number): string {
  return hours === 8 ? `${pct(rate)} / 8h` : `${pct(rate)} / ${hours}h (${pct((rate * 8) / hours)} / 8h)`;
}

/** Funding as charged, and scaled to 8 h. Leans only at the extremes: shorts paying leans long, longs paying leans short. */
export const funding: CheckDef = {
  id: 'funding',
  name: 'Funding',
  role: 'direction',
  // Funding and the positioning rows measure the same thing: which side the crowd is on.
  voteGroup: () => 'crowd',
  inputs: [
    { key: 'longAt', label: 'Leans long at or below (% / 8h)', type: 'float', default: -0.02, min: -1, max: 0, step: 0.005 },
    { key: 'shortAt', label: 'Leans short at or above (% / 8h)', type: 'float', default: 0.05, min: 0, max: 1, step: 0.005 },
  ],
  label: () => 'Funding',
  needs: () => [{ kind: 'row' }],
  evaluate(data, params) {
    const absent = missing(data, { kind: 'row' });
    if (absent) return absent;
    const rate = data.row?.fundingRate;
    const hours = data.symbol?.fundingIntervalHours;
    if (rate == null || !Number.isFinite(rate) || !hours) return { lean: 'na', text: 'n/a · no funding rate' };
    const per8h = (rate * 8) / hours;
    // The rate as Binance charges it first; the 8 h figure the thresholds are read against after.
    const text = fundingText(rate, hours);
    // Rounded to the shown precision first, so -0.0200000001 still counts as -0.02.
    const shown = Number(per8h.toFixed(6));
    if (shown <= (params.longAt as number)) return { lean: 'long', text: `${text} · shorts pay` };
    if (shown >= (params.shortAt as number)) return { lean: 'short', text: `${text} · longs pay` };
    return { lean: 'neutral', text };
  },
};
