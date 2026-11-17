import type { DepthReading, Fundamentals, ServerMsg } from '@scalphelper/shared';
import { create } from 'zustand';
import { CHECKLIST_START_DELAY_MS } from '../lib/checklistData';

/** The server pushes a depth reading every second; one older than this is not shown. */
export const DEPTH_STALE_MS = 3000;

/** True when the depth reading received at `receivedAt` (browser clock) is too old to show. */
export const isDepthStale = (receivedAt: number, now: number) => now - receivedAt > DEPTH_STALE_MS;

/** What the Market Overview card shows beyond the watchlist row and the checklist feed, as received. */
export interface OverviewState {
  /** The coin sent to the server as `view.overview`. */
  overviewId: string | null;
  /** `receivedAt` is the browser's clock, so the age check does not depend on the server's. */
  depth: { symbol: string; reading: DepthReading; receivedAt: number } | null;
  spot: { symbol: string; price: number | null } | null;
  /** By futures base asset. */
  fundamentals: Record<string, Fundamentals>;
  /** When the table was last read (unix ms). */
  fundamentalsAt: number | null;
  /** Handles 'depth', 'spot' and 'fundamentals'; ignores the rest. */
  onMessage(message: ServerMsg): void;
  /** Clears depth and spot when the id changes. */
  setOverview(id: string | null): void;
  /** Clears depth and spot, keeping the coin: the panel was closed, so the server stops serving them. */
  clearLive(): void;
  setTable(list: Fundamentals[], at: number): void;
  reset(): void;
}

const initial = {
  overviewId: null as string | null,
  depth: null as OverviewState['depth'],
  spot: null as OverviewState['spot'],
  fundamentals: {} as Record<string, Fundamentals>,
  fundamentalsAt: null as number | null,
};

export const useOverviewStore = create<OverviewState>((set, get) => ({
  ...initial,
  onMessage(message) {
    switch (message.type) {
      case 'depth': {
        // A reading for the coin just left can still arrive after a switch: never shown.
        if (message.symbol !== get().overviewId) return;
        const { type: _type, symbol, ...reading } = message;
        set({ depth: { symbol, reading, receivedAt: Date.now() } });
        return;
      }
      case 'spot':
        if (message.symbol !== get().overviewId) return;
        set({ spot: { symbol: message.symbol, price: message.price } });
        return;
      case 'fundamentals':
        set((s) => ({ fundamentals: { ...s.fundamentals, [message.record.base]: message.record } }));
        return;
      default:
        return;
    }
  },
  setOverview(id) {
    if (id === get().overviewId) return;
    set({ overviewId: id, depth: null, spot: null });
  },
  clearLive() {
    set({ depth: null, spot: null });
  },
  setTable(list, at) {
    set({ fundamentals: Object.fromEntries(list.map((r) => [r.base, r])), fundamentalsAt: at });
  },
  reset() {
    set({ ...initial });
  },
}));

/**
 * Calls `apply(id)` 300 ms after the last `show(id)` (the checklist's start delay, so a coin stepped
 * past is never named); `show` with the id already applied does nothing.
 */
export function createOverviewGate(
  deps: { setTimer(fn: () => void, ms: number): unknown; clearTimer(t: unknown): void },
  apply: (id: string) => void,
): { show(id: string): void; dispose(): void } {
  let applied: string | null = null;
  let timer: unknown = null;
  const cancel = () => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  };
  return {
    show(id) {
      cancel();
      if (id === applied) return;
      timer = deps.setTimer(() => {
        timer = null;
        applied = id;
        apply(id);
      }, CHECKLIST_START_DELAY_MS);
    },
    dispose: cancel,
  };
}
