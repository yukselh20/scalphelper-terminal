import type { InputSpec, Params } from '../indicators/types';
import { ratioKey, type DepthReading, type FundingSample, type RatioKind, type RatioPeriod, type RatioPoint } from '../overview';
import type { TimeframeId } from '../timeframes';
import type { Candle, OiPoint, SymbolInfo, WatchRow } from '../types';
import type { MarketFilter } from '../workspace';

/** What a checklist row reads. */
export type Need =
  | { kind: 'candles'; tf: TimeframeId }
  | { kind: 'oi'; tf: TimeframeId }
  | { kind: 'row' }
  | { kind: 'ratio'; ratio: RatioKind; period: RatioPeriod }
  | { kind: 'fundingHist' }
  | { kind: 'depth' };

/** 'candles:4h', 'oi:4h', 'row', 'ratio:longShort:5m', 'fundingHist', 'depth': the key of a need in `CheckData.reasons`. */
export function needKey(need: Need): string {
  switch (need.kind) {
    case 'row':
    case 'fundingHist':
    case 'depth':
      return need.kind;
    case 'ratio':
      return `ratio:${ratioKey(need.ratio, need.period)}`;
    default:
      return `${need.kind}:${need.tf}`;
  }
}

/** Everything the rows of one coin read. Anything not loaded yet is absent. */
export interface CheckData {
  /** As fetched: the last bar of each array is still forming. */
  candles: Partial<Record<TimeframeId, Candle[]>>;
  oi: Partial<Record<TimeframeId, OiPoint[]>>;
  /** The coin's watchlist row. */
  row: WatchRow | null;
  symbol: SymbolInfo | null;
  /** By 24h USD volume among the coins of the watchlist's market filter (`market`). */
  rank: { position: number; of: number; market: MarketFilter } | null;
  /** needKey → why it is missing, e.g. 'waiting for Binance limit'. */
  reasons: Record<string, string>;
  /** By `ratioKey`, e.g. 'longShort:5m'. Absent while not loaded. */
  ratios: Partial<Record<string, RatioPoint[]>>;
  /** Per-minute funding samples, oldest first; null while not loaded. */
  fundingHist: FundingSample[] | null;
  /** The latest order book reading of this coin; null while none. */
  depth: DepthReading | null;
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
