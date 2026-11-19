import type { FundingRow, KlineCols } from './parse';

const MIN = 60_000;
/** A signal whose coin has no 1m bar within this time after the check has no entry. */
const ENTRY_WINDOW_MS = 15 * MIN;

export const HORIZONS = [
  { id: '1h', min: 60 },
  { id: '4h', min: 240 },
  { id: '24h', min: 1440 },
] as const;
export type HorizonId = (typeof HORIZONS)[number]['id'];

/** Percent per side. */
export interface Costs {
  feePct: number;
  slipPct: number;
}

export interface Outcome {
  horizon: HorizonId;
  entryMs: number;
  entry: number;
  /** Close time of the exit bar. */
  exitMs: number;
  exit: number;
  heldMin: number;
  grossPct: number;
  /** Funding paid by the side (positive = paid), percent of notional. */
  fundingPct: number;
  netPct: number;
  mfePct: number;
  maePct: number;
  /** The coin's data ended inside the window (delisted): exit at its last price. */
  delisted: boolean;
  /** The window runs past the end of the downloaded data: left out of this horizon's statistics. */
  incomplete: boolean;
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
 * What followed a signal at `checkMs`: entry at the open of the first 1m bar at or after the check,
 * exit at the close of the last 1m bar inside each horizon, fees and slippage on both sides, and
 * the funding settled in (entry, exit]. MFE/MAE from the 1m highs and lows, as percent of entry
 * for the side (MAE ≤ 0). `ends.symbolLastMs` = close time of the coin's last 1m bar;
 * `ends.dataEndMs` = end of the downloaded data; `ends.m1EndMs` = end of the 1m months loaded
 * without a hole (a month file missing from the bucket cuts it short): a window past it is
 * incomplete, never a shorter result.
 */
export function outcomes(side: 'long' | 'short', checkMs: number, m1: KlineCols, funding: FundingRow[], costs: Costs, ends: { symbolLastMs: number; dataEndMs: number; m1EndMs?: number }): Outcome[] | null {
  const e = lowerBound(m1.openMs, checkMs);
  if (e >= m1.openMs.length || m1.openMs[e]! > checkMs + ENTRY_WINDOW_MS) return null;
  const entryMs = m1.openMs[e]!;
  const entry = m1.o[e]!;
  const dir = side === 'long' ? 1 : -1;
  const roundTrip = 2 * (costs.feePct + costs.slipPct);
  const coveredMs = Math.min(ends.dataEndMs, ends.m1EndMs ?? Infinity);
  return HORIZONS.map(({ id, min }) => {
    const end = entryMs + min * MIN;
    const x = Math.max(e, lowerBound(m1.openMs, end) - 1);
    const exitMs = m1.openMs[x]! + MIN;
    const exit = m1.c[x]!;
    let hi = -Infinity;
    let lo = Infinity;
    for (let i = e; i <= x; i++) {
      hi = Math.max(hi, m1.h[i]!);
      lo = Math.min(lo, m1.l[i]!);
    }
    const up = (hi / entry - 1) * 100;
    const down = (lo / entry - 1) * 100;
    let rateSum = 0;
    // The files stamp settlements a few ms late (00:00:00.015): on the minute they belong to.
    for (const f of funding) {
      const settledMs = Math.round(f.tMs / MIN) * MIN;
      if (settledMs > entryMs && settledMs <= exitMs) rateSum += f.rate;
    }
    const fundingPct = dir * rateSum * 100;
    const grossPct = dir * (exit / entry - 1) * 100;
    const delisted = ends.symbolLastMs < end && end <= ends.dataEndMs && ends.symbolLastMs <= coveredMs;
    return {
      horizon: id,
      entryMs,
      entry,
      exitMs,
      exit,
      heldMin: Math.round((exitMs - entryMs) / MIN),
      grossPct,
      fundingPct,
      netPct: grossPct - roundTrip - fundingPct,
      mfePct: side === 'long' ? up : -down,
      maePct: side === 'long' ? down : -up,
      delisted,
      incomplete: end > ends.dataEndMs || (!delisted && end > coveredMs),
    };
  });
}
