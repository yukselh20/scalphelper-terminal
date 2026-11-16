import type { InputSpec, Params } from '../indicators/types';
import type { TimeframeId } from '../timeframes';
import type { Candle, OiPoint, SymbolInfo, WatchRow } from '../types';

/** What a checklist row reads. Milestone 3 adds kinds here: 'longShort', 'depth', 'exposure'. */
export type Need = { kind: 'candles'; tf: TimeframeId } | { kind: 'oi'; tf: TimeframeId } | { kind: 'row' };

/** 'candles:4h', 'oi:4h', 'row': the key of a need in `CheckData.reasons`. */
export function needKey(need: Need): string {
  return need.kind === 'row' ? 'row' : `${need.kind}:${need.tf}`;
}

/** Everything the rows of one coin read. Anything not loaded yet is absent. */
export interface CheckData {
  /** As fetched: the last bar of each array is still forming. */
  candles: Partial<Record<TimeframeId, Candle[]>>;
  oi: Partial<Record<TimeframeId, OiPoint[]>>;
  /** The coin's watchlist row. */
  row: WatchRow | null;
  symbol: SymbolInfo | null;
  /** By 24h USD volume within the current market filter. */
  rank: { position: number; of: number } | null;
  /** needKey → why it is missing, e.g. 'waiting for Binance limit'. */
  reasons: Record<string, string>;
}

/** Evidence for one row. 'na' when the data is missing; the text then starts with 'n/a'. */
export interface CheckResult {
  lean: 'long' | 'short' | 'neutral' | 'na';
  text: string;
}

/**
 * A checklist row: plain data in, a lean and a sentence out, like an indicator definition. Only
 * 'direction' rows count toward the lean.
 */
export interface CheckDef {
  id: string;
  /** For the "add row" menu. */
  name: string;
  role: 'direction' | 'condition';
  /** Rows with the same group share one vote (see leanOf). */
  voteGroup?(params: Params): string;
  inputs: InputSpec[];
  /** 'Trend 4h'. */
  label(params: Params): string;
  needs(params: Params): Need[];
  /** `params` have already been cleaned against `inputs`. */
  evaluate(data: CheckData, params: Params): CheckResult;
}

/** One row of the user's checklist, as saved. */
export interface ChecklistRow {
  id: string;
  defId: string;
  params: Params;
}
