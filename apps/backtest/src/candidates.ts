import type { MarketFilter } from '@scalphelper/shared';
import type { MarketTimeline } from './market';

const DAY_MS = 86_400_000;
/** Days of history before a candidate day: the 7-day percentile of the crowd condition. */
const HISTORY_DAYS = 7;
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The coin-days whose metrics (and 1h/4h klines) the replay can need: a coin is a candidate on a
 * UTC day when at some check it is among the top `maxTopN` by 24h % (largest loss for short) of the
 * market, or passes `volume` (rank ≤ maxRank, or ≥ minVolUsd when > 0) — the latter for the
 * ablation that drops condition 1. Each candidate day brings the 7 days before it.
 */
export function candidateDays(
  timeline: MarketTimeline,
  fromMs: number,
  toMs: number,
  side: 'long' | 'short',
  maxTopN: number,
  volume: { maxRank: number; minVolUsd: number },
  market: MarketFilter = 'crypto',
): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  const add = (id: string, t: number) => {
    let days = out.get(id);
    if (!days) out.set(id, (days = new Set()));
    const day = Math.floor(t / DAY_MS) * DAY_MS;
    if (days.has(dayKey(day))) return;
    for (let k = 0; k <= HISTORY_DAYS; k++) days.add(dayKey(day - k * DAY_MS));
  };
  const sign = side === 'long' ? -1 : 1;
  for (const snap of timeline.snapshots(fromMs, toMs)) {
    const kinds = new Map(snap.symbols.map((s) => [s.id, s.kind]));
    const rows = snap.rows.filter((r) => (market === 'all' || kinds.get(r.id) === market) && r.chgPct != null && Number.isFinite(r.chgPct) && r.volUsd != null);
    const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const gain = [...rows].sort((a, b) => sign * (a.chgPct! - b.chgPct!) || byId(a, b));
    const vol = [...rows].sort((a, b) => b.volUsd! - a.volUsd! || byId(a, b));
    for (let k = 0; k < Math.min(maxTopN, gain.length); k++) add(gain[k]!.id, snap.tMs);
    vol.forEach((r, k) => {
      if (k + 1 <= volume.maxRank || (volume.minVolUsd > 0 && r.volUsd! >= volume.minVolUsd)) add(r.id, snap.tMs);
    });
  }
  return out;
}
