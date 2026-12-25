import { symbolKind } from '@scalphelper/shared';
import { DAY_MS, monthOf } from './keys';
import type { FundingRow, KlineCols } from './parse';

// One coin's cached 15m bars and funding turned into daily numbers for the trend backtest. The rules
// are the registered ones in docs/trials.md (trial 2).

const BAR_MS = 900_000;
/** Zero-volume bars in a row that mean the coin stopped trading (24 h). */
const DEAD_BARS = 96;
const MIN = 60_000;

/** Midnights: index 0 = `startMs`, and index `days` = the end of the data. */
export interface DayAxis {
  startMs: number;
  days: number;
}

/** One uninterrupted life of a contract. Every array has `axis.days + 1` entries, one per midnight. */
export interface DaySegment {
  binance: string;
  /** Open of the first traded bar. */
  startMs: number;
  /** Close time of the last traded bar. */
  endMs: number;
  /** Last close known at 00:00, carried through holes and past the end. NaN before the start. */
  close: Float64Array;
  /** Open of the 00:15 bar, NaN when there is none: no trade is possible. */
  px: Float64Array;
  /** Quote volume of the bars opened that day. */
  qv: Float64Array;
  /** Funding a long of one unit pays from 00:15 (excluded) to the next 00:15 (included). */
  fund: Float64Array;
  /** 1 = the month has no funding file. */
  fundMissing: Uint8Array;
}

function lowerBound(a: Float64Array, value: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid]! < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The bar ranges [from, to) in which a ticker was one live contract: cut at zero-volume runs of 24 h
 * or more and at an onboard date over 3 days after the first bar, without zero-volume bars at a
 * dead end. A hole in the files is not a cut.
 */
export function splitSegments(k: KlineCols, opts: { dataEndMs: number; onboardMs?: number }): { from: number; to: number }[] {
  const n = k.openMs.length;
  const traded = (i: number) => k.qv[i]! > 0;
  const onboard = opts.onboardMs === undefined ? NaN : Math.floor(opts.onboardMs / BAR_MS) * BAR_MS;
  const cut = n > 0 && onboard - k.openMs[0]! > 3 * DAY_MS ? lowerBound(k.openMs, onboard) : n;
  const out: { from: number; to: number }[] = [];
  let from = -1;
  let last = -1;
  const close = (to: number) => {
    if (from >= 0) out.push({ from, to });
    from = -1;
  };
  for (let i = 0; i < n; i++) {
    if (i === cut) close(last + 1);
    if (traded(i)) {
      if (from < 0) from = i;
      last = i;
    } else if (i - last >= DEAD_BARS) close(last + 1);
  }
  // Quiet bars at the very end of the data are only quiet; anywhere else they follow a delisting.
  if (n > 0) close(k.openMs[n - 1]! + BAR_MS >= opts.dataEndMs ? n : last + 1);
  return out;
}

export interface SeriesOptions {
  binance: string;
  axis: DayAxis;
  funding: FundingRow[];
  missingFundingMonths: Set<string>;
  dataEndMs: number;
  onboardMs?: number;
}

export function dailySeries(k: KlineCols, opts: SeriesOptions): DaySegment[] {
  const { axis } = opts;
  const size = axis.days + 1;
  return splitSegments(k, opts).map(({ from, to }) => {
    const startMs = k.openMs[from]!;
    const endMs = k.openMs[to - 1]! + BAR_MS;
    /** Last bar of the segment opened before `t`, or -1. */
    const barBefore = (t: number) => {
      const i = Math.min(lowerBound(k.openMs, t), to) - 1;
      return i >= from ? i : -1;
    };
    const close = new Float64Array(size).fill(NaN);
    const px = new Float64Array(size).fill(NaN);
    const qv = new Float64Array(size);
    const fund = new Float64Array(size);
    const fundMissing = new Uint8Array(size);
    for (let d = 0; d < size; d++) {
      const midnight = axis.startMs + d * DAY_MS;
      const c = barBefore(midnight);
      if (c >= 0) close[d] = k.c[c]!;
      const p = lowerBound(k.openMs, midnight + BAR_MS);
      if (p >= from && p < to && k.openMs[p] === midnight + BAR_MS) px[d] = k.o[p]!;
      if (opts.missingFundingMonths.has(monthOf(midnight))) fundMissing[d] = 1;
    }
    for (let i = from; i < to; i++) {
      const d = Math.floor((k.openMs[i]! - axis.startMs) / DAY_MS);
      if (d >= 0 && d < size && Number.isFinite(k.qv[i]!)) qv[d]! += k.qv[i]!;
    }
    for (const f of opts.funding) {
      // The files stamp settlements a few ms late: on the minute they belong to.
      const t = Math.round(f.tMs / MIN) * MIN;
      if (t <= startMs || t > endMs) continue;
      const d = Math.ceil((t - axis.startMs - BAR_MS) / DAY_MS) - 1;
      if (d < 0 || d >= size) continue;
      const at = lowerBound(k.openMs, t);
      const price = at < to && k.openMs[at] === t ? k.o[at]! : k.c[barBefore(t)]!;
      fund[d]! += f.rate * price;
    }
    return { binance: opts.binance, startMs, endMs, close, px, qv, fund, fundMissing };
  });
}

/** Index contracts exchangeInfo no longer lists. */
const DELISTED_INDEX = new Set(['BLUEBIRDUSDT', 'FOOTBALLUSDT']);
const STABLECOINS = new Set(['USDCUSDT']);

export interface ContractInfo {
  contractType?: string;
  underlyingType?: string;
  underlyingSubType?: string[];
  onboardDate?: number;
}

/** The segments the universe may pick from: no index, stablecoin or TradFi contract; an older crypto coin under a TradFi ticker stays. */
export function eligibleSegments<S extends { startMs: number }>(binance: string, info: ContractInfo | undefined, segments: S[]): S[] {
  if (info?.underlyingType === 'INDEX' || DELISTED_INDEX.has(binance) || STABLECOINS.has(binance)) return [];
  if (symbolKind(info as Record<string, unknown> | undefined) !== 'tradfi') return segments;
  const onboard = Math.floor((info?.onboardDate ?? 0) / BAR_MS) * BAR_MS;
  // The archive's first bar can open up to one bar before the onboard minute.
  return segments.filter((s) => s.startMs < onboard - DAY_MS);
}
