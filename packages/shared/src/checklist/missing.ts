import { ratioKey } from '../overview';
import { needKey, type CheckData, type CheckResult, type Need } from './types';

function isAbsent(data: CheckData, need: Need): boolean {
  switch (need.kind) {
    case 'row':
      return data.row === null;
    case 'candles':
      return data.candles[need.tf] === undefined;
    case 'oi':
      return data.oi[need.tf] === undefined;
    case 'ratio':
      return data.ratios[ratioKey(need.ratio, need.period)] === undefined;
    case 'fundingHist':
      return data.fundingHist === null;
    case 'depth':
      return data.depth === null;
  }
}

/** The 'na' result for a need that is not loaded, with the reason when one is known; null when it is there. */
export function missing(data: CheckData, need: Need): CheckResult | null {
  return isAbsent(data, need) ? { lean: 'na', text: `n/a · ${data.reasons[needKey(need)] ?? 'loading'}` } : null;
}
