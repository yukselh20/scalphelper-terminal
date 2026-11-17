import type { Candle } from '../../types';
import type { FundingSample } from '../../overview';
import { missing } from '../missing';
import type { CheckDef } from '../types';

/** Samples further apart than this are not one run (the stream was down). */
const MAX_GAP_MS = 90_000;
const HOUR = 3_600_000;
const VOLUME_BARS = 15;
const round9 = (value: number) => Number(value.toFixed(9));
/** '−0.060 %', '+0.060 %'. */
const signed3 = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)} %`;

/**
 * Samples this close to a settlement are not used: the rate is read from the last mark price frame,
 * up to a second old, so the sample stamped on the settlement still carries the old period's
 * prediction, and when Binance switches to the next period's is not known to the minute.
 */
const QUIET_BEFORE_MS = 60_000;
const QUIET_AFTER_MS = 120_000;

/**
 * The newest run of samples one minute apart that does not cross a funding settlement: leave out
 * the samples from 1 min before to 2 min after each settlement, then walk back from the newest
 * sample while the gap to the previous one is at most 90 s and both lie in the same settlement
 * period (settlements are multiples of the interval, UTC).
 */
export function usableRun(all: FundingSample[], fundingIntervalHours: number): FundingSample[] {
  const period = fundingIntervalHours * HOUR;
  const samples = all.filter((s) => {
    const sinceSettlement = ((s.t % period) + period) % period;
    return sinceSettlement > QUIET_AFTER_MS && sinceSettlement < period - QUIET_BEFORE_MS;
  });
  if (samples.length === 0) return [];
  const run = [samples[samples.length - 1]!];
  for (let i = samples.length - 2; i >= 0; i--) {
    const earlier = samples[i]!;
    const later = run[0]!;
    const gap = later.t - earlier.t;
    if (gap <= 0 || gap > MAX_GAP_MS || Math.floor(earlier.t / period) !== Math.floor(later.t / period)) break;
    run.unshift(earlier);
  }
  return run;
}

/** The samples a trend over `window` minutes reads: the newest `window + 1` of the usable run. */
export function trendWindow(all: FundingSample[], fundingIntervalHours: number, window: number): FundingSample[] {
  return usableRun(all, fundingIntervalHours).slice(-(window + 1));
}

/**
 * Whether the last 15 closed 1m bars carry more volume than the 15 before them (the forming bar,
 * the last one, is left out); null with fewer than 30 closed bars.
 */
export function volumeRising(candles1m: Candle[] | undefined): boolean | null {
  const closed = candles1m?.slice(0, -1) ?? [];
  if (closed.length < 2 * VOLUME_BARS) return null;
  const sum = (from: number, to: number) => closed.slice(from, to).reduce((s, c) => s + c.v, 0);
  return sum(closed.length - VOLUME_BARS, closed.length) > sum(closed.length - 2 * VOLUME_BARS, closed.length - VOLUME_BARS);
}

/**
 * Predicted funding moving steadily over the last minutes: falling leans long, rising leans short.
 * A move must be large enough, most steps must go its way, and no single step may carry it.
 */
export const fundingTrend: CheckDef = {
  id: 'fundingTrend',
  name: 'Funding trend',
  role: 'direction',
  voteGroup: () => 'crowd',
  inputs: [
    { key: 'window', label: 'Window (minutes)', type: 'int', default: 30, min: 10, max: 120 },
    { key: 'minMove', label: 'Least move (% / 8h)', type: 'float', default: 0.05, min: 0.001, max: 1, step: 0.005 },
    { key: 'stepShare', label: 'Steps in its direction (%)', type: 'int', default: 60, min: 50, max: 100 },
    { key: 'maxStep', label: 'Largest step (% of the move)', type: 'int', default: 50, min: 10, max: 100 },
  ],
  label: () => 'Funding trend',
  needs: () => [{ kind: 'fundingHist' }, { kind: 'row' }, { kind: 'candles', tf: '1m' }],
  evaluate(data, params) {
    const absent = missing(data, { kind: 'fundingHist' });
    if (absent) return absent;
    const hours = data.symbol?.fundingIntervalHours;
    if (!hours) return { lean: 'na', text: 'n/a · loading' };
    const window = params.window as number;
    // Samples are on the minute; the quiet zones leave (minutes per period − 4) of them per period.
    const longest = (hours * HOUR - QUIET_BEFORE_MS - QUIET_AFTER_MS) / 60_000 - 2;
    if (window > longest) return { lean: 'na', text: `n/a · window over ${longest} min for ${hours}h funding` };
    const run = usableRun(data.fundingHist!, hours);
    if (run.length < window + 1) return { lean: 'na', text: `n/a · collecting (${Math.max(0, run.length - 1)} min)` };

    const rates = run.slice(-(window + 1)).map((s) => (s.rate * 8) / hours);
    const move = round9(rates[rates.length - 1]! - rates[0]!);
    const steps = rates.slice(1).map((r, i) => round9(r - rates[i]!));
    const moving = steps.filter((s) => s !== 0);
    const down = moving.filter((s) => s < 0).length;
    const up = moving.length - down;
    const largest = Math.max(0, ...steps.map(Math.abs));
    const minMove = params.minMove as number;
    const share = params.stepShare as number;
    const jumpFree = largest <= ((params.maxStep as number) / 100) * Math.abs(move) + 1e-12;
    const span = `${signed3(move)} / 8h over ${window} min`;

    let lean: 'long' | 'short' | null = null;
    let text = '';
    if (move <= -minMove && moving.length > 0 && (down / moving.length) * 100 >= share && jumpFree) {
      lean = 'long';
      text = `falling ${span} · ${down} of ${moving.length} steps down`;
    } else if (move >= minMove && moving.length > 0 && (up / moving.length) * 100 >= share && jumpFree) {
      lean = 'short';
      text = `rising ${span} · ${up} of ${moving.length} steps up`;
    }
    if (!lean) return { lean: 'neutral', text: `no steady move (${span})` };

    // Confirmation only: the last 15 closed 1m bars against the 15 before them.
    if (volumeRising(data.candles['1m']) === true) text += ' · volume rising';
    return { lean, text };
  },
};
