import type { FastContext, TradeView } from './journal';

const DAY = 86_400_000;
export const FAST: FastContext = { fundingPct: 0.01, fundingHours: 8, oiChgPct: 1.5, oiWindowMin: 15, chgPct: 4, volUsd: 5e7, volRank: { position: 12, of: 500, kind: 'crypto' }, btcChgPct: 0.5, book: null };

/** A finished paper long for tests: `net` percent, taken on day `day`. */
export function doneTrade(i: number, net: number, day: number, patch: Partial<TradeView> = {}): TradeView {
  const t = Date.UTC(2026, 0, 1) + day * DAY + i * 1000;
  return {
    id: `trade-${i}`, symbol: 'AUSDT_PERP', side: 'long', mode: 'paper', stop: 98, target: null, tags: ['OI'], note: '', confidence: 2,
    t, entry: 100, btcEntry: 50_000, stopPct: 2, stopMoves: [], fast: FAST, context: null, closeAskedAt: null, voidAskedAt: null, waiting: null,
    exit: { kind: 'manual', t: t + 60_000, price: 100 + net, bestPct: 1, worstPct: -1, partial: false },
    result: { fundingPct: 0, netPct: net, r: net / 2, btcPct: 0.25 },
    horizons: {}, void: null, ...patch,
  };
}
