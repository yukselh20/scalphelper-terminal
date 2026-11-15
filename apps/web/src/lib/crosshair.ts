import type { TimeframeId } from '@scalphelper/shared';

const FIXED_SECONDS: Record<Exclude<TimeframeId, '1mo' | '1w'>, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '30m': 1800,
  '1h': 3600,
  '4h': 14_400,
  '1d': 86_400,
};
const WEEK = 604_800;
/** 1970-01-05, the first Monday: Binance weekly bars open on Monday 00:00 UTC. */
const FIRST_MONDAY = 345_600;

/** Open time (unix seconds) of the bar of timeframe `tf` that contains the moment `tSec`. */
export function containingBarTime(tSec: number, tf: TimeframeId): number {
  if (tf === '1mo') {
    const d = new Date(tSec * 1000);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  }
  if (tf === '1w') return Math.floor((tSec - FIRST_MONDAY) / WEEK) * WEEK + FIRST_MONDAY;
  const size = FIXED_SECONDS[tf];
  return Math.floor(tSec / size) * size;
}

export interface CrosshairTarget {
  tf: TimeframeId;
  /** Shows the crosshair on the bar that opens at `tSec`, or clears it. */
  setCrosshair(tSec: number | null): void;
}

/**
 * Keeps the crosshair of a tab's panes in step by time. The panes have different timeframes, so a
 * moment hovered in one is shown on the bar that contains it in each of the others. Zoom and
 * scroll are not synced.
 */
export function createCrosshairHub() {
  const targets = new Map<string, CrosshairTarget>();
  return {
    register(paneId: string, target: CrosshairTarget): void {
      targets.set(paneId, target);
    },
    unregister(paneId: string): void {
      targets.delete(paneId);
    },
    /** The crosshair moved in pane `fromPaneId` to the moment `tSec` (null: it left the pane). */
    moved(fromPaneId: string, tSec: number | null): void {
      for (const [paneId, target] of targets) {
        if (paneId === fromPaneId) continue;
        target.setCrosshair(tSec == null ? null : containingBarTime(tSec, target.tf));
      }
    },
  };
}

export type CrosshairHub = ReturnType<typeof createCrosshairHub>;
