import { timeframeLabel, type TimeframeId } from '../../timeframes';
import { missing } from '../missing';
import type { Params } from '../../indicators/types';
import type { CheckData, CheckDef } from '../types';
import { crowdReading, percentileOpts } from './positioning';
import { scaledThreshold } from './priceOi';
import { ALL_TIMEFRAMES } from './trend';

type Side = 'longs' | 'shorts';

/** '−0.104 %': three decimals, with a real minus sign. */
const pct3 = (value: number) => `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)} %`;
/** '+32.6 %', '−4.1 %'. */
const signed = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} %`;
const round6 = (value: number) => Number(value.toFixed(6));

/**
 * Which side the crowd is on, from funding (at its thresholds, per 8 h) and the long/short accounts
 * (the Long/short row's rule: majority side, confirmed by the percentile), without price. Funding
 * never names the side the accounts are the minority on. n/a when neither is known.
 */
export function crowdedSideOf(data: CheckData, params: Params): { side: Side | 'none'; text: string } | { na: string } {
  // Funding: names a side at its thresholds, read per 8 h. Missing funding names nothing.
  let funding: { side: Side | null; text: string } | null = null;
  const rate = data.row?.fundingRate;
  const hours = data.symbol?.fundingIntervalHours;
  if (rate != null && Number.isFinite(rate) && hours) {
    const per8h = round6((rate * 8) / hours);
    const side = per8h <= (params.shortsPayAt as number) ? 'shorts' : per8h >= (params.longsPayAt as number) ? 'longs' : null;
    funding = { side, text: `${pct3(rate)} / ${hours}h` };
  }

  // Accounts: the Long/short row's rule (majority side, confirmed by the percentile).
  let accounts: { side: Side | null; majority: Side | null; text: string } | null = null;
  let accountsWhy = 'loading';
  const ratioAbsent = missing(data, { kind: 'ratio', ratio: 'longShort', period: '5m' }) ?? missing(data, { kind: 'ratio', ratio: 'longShort', period: '1h' });
  if (ratioAbsent) accountsWhy = ratioAbsent.text.replace(/^n\/a · /, '');
  else {
    const reading = crowdReading(data.ratios['longShort:5m']!, data.ratios['longShort:1h']!, percentileOpts(params));
    if ('na' in reading) accountsWhy = reading.na;
    else {
      const majority = reading.value > 50 ? 'longs' : reading.value < 50 ? 'shorts' : null;
      accounts = { side: reading.side === 'none' ? null : reading.side, majority, text: `${reading.value.toFixed(1)} % long` };
    }
  }

  if (!funding && !accounts) return { na: accountsWhy };
  const fSide = funding?.side ?? null;
  const aSide = accounts?.side ?? null;
  const majority = accounts?.majority ?? null;
  if ((fSide && aSide && fSide !== aSide) || (fSide && majority && fSide !== majority)) return { side: 'none', text: 'funding and accounts disagree' };
  const crowd = fSide ?? aSide;
  if (!crowd) return { side: 'none', text: 'no crowded side' };
  const why = fSide && aSide ? `funding ${funding!.text}, ${accounts!.text}` : fSide ? `funding only: ${funding!.text}` : `accounts only: ${accounts!.text}`;
  return { side: crowd, text: `${crowd} crowded (${why})` };
}

/**
 * Which side the crowd is on, from funding and from the long/short accounts, against where price
 * went: a crowded side that price moves against leans the other way.
 */
export const crowdedSide: CheckDef = {
  id: 'crowdedSide',
  name: 'Crowded side',
  role: 'direction',
  voteGroup: () => 'crowd',
  inputs: [
    { key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: ALL_TIMEFRAMES },
    { key: 'bars', label: 'Bars', type: 'int', default: 6, min: 1, max: 100 },
    { key: 'priceAt4h', label: 'Price moved beyond (% at 4h)', type: 'float', default: 1, min: 0.01, max: 100, step: 0.1 },
    { key: 'shortsPayAt', label: 'Shorts crowded at or below (% / 8h)', type: 'float', default: -0.02, min: -1, max: 0, step: 0.005 },
    { key: 'longsPayAt', label: 'Longs crowded at or above (% / 8h)', type: 'float', default: 0.05, min: 0, max: 1, step: 0.005 },
    { key: 'highPct', label: 'Accounts crowded long at or above percentile', type: 'int', default: 80, min: 50, max: 99 },
    { key: 'lowPct', label: 'Accounts crowded short at or below percentile', type: 'int', default: 20, min: 1, max: 50 },
    { key: 'days', label: 'Days of hourly history', type: 'int', default: 7, min: 1, max: 7 },
  ],
  label: (params) => `Crowded side ${timeframeLabel(params.tf as TimeframeId)}`,
  needs: (params) => [
    { kind: 'row' },
    { kind: 'candles', tf: params.tf as TimeframeId },
    { kind: 'ratio', ratio: 'longShort', period: '5m' },
    { kind: 'ratio', ratio: 'longShort', period: '1h' },
  ],
  evaluate(data, params) {
    const tf = params.tf as TimeframeId;
    const candlesAbsent = missing(data, { kind: 'candles', tf });
    if (candlesAbsent) return candlesAbsent;

    const crowd = crowdedSideOf(data, params);
    if ('na' in crowd) return { lean: 'na', text: `n/a · ${crowd.na}` };
    if (crowd.side === 'none') return { lean: 'neutral', text: crowd.text };
    const head = crowd.text;

    const closed = data.candles[tf]!.slice(0, -1);
    const bars = params.bars as number;
    if (closed.length < bars + 1) return { lean: 'na', text: 'n/a · not enough history' };
    const start = closed[closed.length - 1 - bars]!;
    const end = closed[closed.length - 1]!;
    if (!(start.c > 0)) return { lean: 'na', text: 'n/a · not enough history' };
    const change = (end.c / start.c - 1) * 100;
    const at = scaledThreshold(params.priceAt4h as number, tf);
    const move = change > at ? 'up' : change < -at ? 'down' : 'flat';
    if (crowd.side === 'shorts' && move === 'up') return { lean: 'long', text: `${head} · price ${signed(change)} against them` };
    if (crowd.side === 'longs' && move === 'down') return { lean: 'short', text: `${head} · price ${signed(change)} against them` };
    return { lean: 'neutral', text: `${head} · price ${move === 'flat' ? 'flat' : 'with them'}` };
  },
};
