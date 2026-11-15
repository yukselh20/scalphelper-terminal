import type { CacheInfo } from './api';

/** `cached`: the server had every pane in memory. `tab`: another open tab (charts mount). `uncached`: Binance had to be asked. */
export type SwitchCase = 'cached' | 'tab' | 'uncached';

export interface SwitchRecord {
  case: SwitchCase;
  /** Key press or click until every pane has painted the new coin's candles and indicators. */
  candlesMs: number;
  /**
   * From there until every pane has its OI history. 'left before OI': the next switch started
   * first. null: not arrived yet (or never, on the coin still shown).
   */
  oiMs: number | typeof LEFT_BEFORE_OI | null;
  panes: number;
  symbolId: string;
  /** Wall-clock time of the switch (unix ms). */
  at: number;
}

export interface CaseSummary {
  n: number;
  last: number;
  median: number;
  p95: number;
  oiMedian: number | null;
}

const KEEP = 200;
export const LEFT_BEFORE_OI = 'left before OI';

function median(sorted: number[]): number {
  const mid = sorted.length / 2;
  return sorted.length % 2 === 1 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
/** Nearest-rank percentile. */
function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)]!;
}

/**
 * Measures coin and tab switches as the user experiences them. One switch is open at a time: it
 * starts at the key press or click and completes when every pane of the active tab has reported
 * that it painted. A new switch before that discards the unfinished one.
 */
export function createSwitchTiming(now: () => number = () => performance.now()) {
  const records: SwitchRecord[] = [];
  let open: { kind: 'coin' | 'tab'; symbolId: string; startedAt: number; waiting: Set<string>; panes: string[]; allCached: boolean } | null = null;
  /** The completed switch whose OI history is still arriving. */
  let oiPending: { record: SwitchRecord; paintedAt: number; waiting: Set<string> } | null = null;
  /** Panes of the open switch whose OI arrived before the switch completed. */
  let earlyOi = new Set<string>();

  return {
    begin(kind: 'coin' | 'tab', symbolId: string, paneIds: string[]): void {
      if (oiPending) oiPending.record.oiMs = LEFT_BEFORE_OI;
      oiPending = null;
      earlyOi = new Set();
      open = paneIds.length === 0 ? null : { kind, symbolId, startedAt: now(), waiting: new Set(paneIds), panes: [...paneIds], allCached: true };
    },
    /** A pane painted the new candles. `cache` is what the server said about that pane's data. */
    paneCandles(paneId: string, cache: CacheInfo): void {
      if (!open || !open.waiting.delete(paneId)) return;
      if (cache !== 'hit' && cache !== 'stale') open.allCached = false;
      if (open.waiting.size > 0) return;
      const paintedAt = now();
      const record: SwitchRecord = {
        case: open.kind === 'tab' ? 'tab' : open.allCached ? 'cached' : 'uncached',
        candlesMs: Math.round(paintedAt - open.startedAt),
        oiMs: null,
        panes: open.panes.length,
        symbolId: open.symbolId,
        at: Date.now(),
      };
      records.push(record);
      if (records.length > KEEP) records.splice(0, records.length - KEEP);
      const waiting = new Set(open.panes.filter((id) => !earlyOi.has(id)));
      open = null;
      if (waiting.size === 0) record.oiMs = 0;
      else oiPending = { record, paintedAt, waiting };
    },
    /** A pane drew its OI history. */
    paneOi(paneId: string): void {
      if (open) {
        if (open.panes.includes(paneId)) earlyOi.add(paneId);
        return;
      }
      if (!oiPending || !oiPending.waiting.delete(paneId) || oiPending.waiting.size > 0) return;
      oiPending.record.oiMs = Math.max(0, Math.round(now() - oiPending.paintedAt));
      oiPending = null;
    },
    /** The last 200 switches, oldest first. */
    records: (): SwitchRecord[] => records,
    summary(): Record<SwitchCase, CaseSummary | null> {
      const of = (kind: SwitchCase): CaseSummary | null => {
        const mine = records.filter((r) => r.case === kind);
        if (mine.length === 0) return null;
        const times = mine.map((r) => r.candlesMs).sort((a, b) => a - b);
        const oi = mine.map((r) => r.oiMs).filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
        return { n: mine.length, last: mine[mine.length - 1]!.candlesMs, median: median(times), p95: percentile(times, 0.95), oiMedian: oi.length > 0 ? median(oi) : null };
      };
      return { cached: of('cached'), tab: of('tab'), uncached: of('uncached') };
    },
    clear(): void {
      records.length = 0;
      open = null;
      oiPending = null;
    },
  };
}

export const switchTiming = createSwitchTiming();

declare global {
  interface Window {
    /** Raw switch measurements, for the end-of-milestone check (see ?perf=1). */
    __switchTimings?: SwitchRecord[];
    __switchSummary?: () => Record<SwitchCase, CaseSummary | null>;
  }
}
if (typeof window !== 'undefined') {
  window.__switchTimings = switchTiming.records();
  window.__switchSummary = () => switchTiming.summary();
}
