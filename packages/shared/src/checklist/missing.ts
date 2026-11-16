import { needKey, type CheckData, type CheckResult, type Need } from './types';

/** The 'na' result for a need that is not loaded, with the reason when one is known; null when it is there. */
export function missing(data: CheckData, need: Need): CheckResult | null {
  const absent = need.kind === 'row' ? data.row === null : need.kind === 'candles' ? data.candles[need.tf] === undefined : data.oi[need.tf] === undefined;
  return absent ? { lean: 'na', text: `n/a · ${data.reasons[needKey(need)] ?? 'loading'}` } : null;
}
