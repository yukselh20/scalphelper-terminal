import type { TimeframeId } from '@scalphelper/shared';
import { create } from 'zustand';
import { buildChartPath, parseChartPath } from '../lib/route';

const DEFAULT_SYMBOL = 'BTCUSDT_PERP';
const DEFAULT_TF: TimeframeId = '1h';

interface ChartState {
  symbolId: string;
  tf: TimeframeId;
  setSymbol(symbolId: string): void;
  setTf(tf: TimeframeId): void;
  /** Re-reads the URL (initial load and browser back/forward). */
  syncFromLocation(): void;
  /** Once the symbol list is known, replaces a symbol that is not listed with the default. */
  ensureKnownSymbol(knownIds: string[]): void;
}

function fromLocation(): { symbolId: string; tf: TimeframeId } {
  return parseChartPath(window.location.pathname) ?? { symbolId: DEFAULT_SYMBOL, tf: DEFAULT_TF };
}

export const useChartStore = create<ChartState>((set, get) => {
  const go = (symbolId: string, tf: TimeframeId, replace = false) => {
    const current = get();
    if (current.symbolId === symbolId && current.tf === tf) return;
    const path = buildChartPath(symbolId, tf);
    if (replace) window.history.replaceState(null, '', path);
    else window.history.pushState(null, '', path);
    set({ symbolId, tf });
  };
  return {
    ...fromLocation(),
    setSymbol: (symbolId) => go(symbolId, get().tf),
    setTf: (tf) => go(get().symbolId, tf),
    syncFromLocation: () => set(fromLocation()),
    ensureKnownSymbol: (knownIds) => {
      if (knownIds.length === 0 || knownIds.includes(get().symbolId)) return;
      go(DEFAULT_SYMBOL, get().tf, true);
    },
  };
});
