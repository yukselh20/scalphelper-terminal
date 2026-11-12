import type { Health, ServerMsg, SymbolInfo } from '@scalphelper/shared';
import { useEffect, useRef } from 'react';
import { Chart } from './components/Chart';
import { StatusBar } from './components/StatusBar';
import { Watchlist } from './components/Watchlist';
import { api } from './lib/api';
import { chartFeed } from './lib/chartFeed';
import { buildChartPath } from './lib/route';
import { connectBackend, type Backend } from './socket';
import { useChartStore } from './stores/chartStore';
import { useStatusStore } from './stores/statusStore';
import { unknownSymbolIds, useWatchlistStore } from './stores/watchlistStore';

let lastSymbolRefresh = 0;

/** A row for a symbol we have no details for is a new listing: fetch the list again, at most every 15 s. */
function refreshSymbolsIfNeeded(rows: ServerMsg & { type: 'watchlist' }): void {
  const state = useWatchlistStore.getState();
  if (Object.keys(state.symbols).length === 0) return; // the first load is already under way
  if (unknownSymbolIds(state, rows.rows).length === 0) return;
  if (Date.now() - lastSymbolRefresh < 15_000) return;
  lastSymbolRefresh = Date.now();
  void loadReferenceData(() => {});
}

function handleMessage(message: ServerMsg): void {
  switch (message.type) {
    case 'watchlist':
      useWatchlistStore.getState().applyBatch(message.snapshot, message.rows);
      refreshSymbolsIfNeeded(message);
      break;
    case 'status':
      useStatusStore.getState().setBinance(message.binance);
      break;
    case 'kline':
    case 'oi':
      chartFeed.emit(message);
      break;
    case 'error':
      console.warn('Backend rejected a message:', message.message);
      break;
  }
}

/**
 * Loads the symbol list. Right after the backend starts it may not have its symbols yet, and it
 * rejects a chart selection for a symbol it does not know, so `onReady` re-sends the selection
 * once the list has arrived.
 */
async function loadReferenceData(onReady: () => void): Promise<void> {
  try {
    const [symbols, health] = await Promise.all([api<SymbolInfo[]>('/api/v1/symbols'), api<Health>('/api/v1/health')]);
    if (symbols.length === 0) throw new Error('symbol list not loaded yet');
    useWatchlistStore.getState().setSymbols(symbols);
    useWatchlistStore.getState().setOiWindowMin(health.oiWindowMin);
    useChartStore.getState().ensureKnownSymbol(symbols.map((s) => s.id));
    onReady();
  } catch {
    setTimeout(() => void loadReferenceData(onReady), 2000);
  }
}

export function App() {
  const symbolId = useChartStore((s) => s.symbolId);
  const tf = useChartStore((s) => s.tf);
  const setSymbol = useChartStore((s) => s.setSymbol);
  const setTf = useChartStore((s) => s.setTf);
  const symbol = useWatchlistStore((s) => s.symbols[symbolId]);
  const epoch = useStatusStore((s) => s.epoch);
  const offline = useStatusStore((s) => s.backendUp === false);
  const backendRef = useRef<Backend | null>(null);

  useEffect(() => {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const backend = connectBackend({
      url: `${scheme}://${window.location.host}/ws`,
      onMessage: handleMessage,
      onConnection: (up) => {
        useStatusStore.getState().setBackendUp(up);
        if (up) void loadReferenceData(sendWatch);
      },
    });
    const sendWatch = () => {
      const { symbolId: s, tf: t } = useChartStore.getState();
      backend.watch(s, t);
    };
    backendRef.current = backend;
    sendWatch();
    const onPopState = () => useChartStore.getState().syncFromLocation();
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
      backend.close();
      backendRef.current = null;
    };
  }, []);

  useEffect(() => {
    backendRef.current?.watch(symbolId, tf);
  }, [symbolId, tf]);

  return (
    <div className={offline ? 'app offline' : 'app'}>
      <main className="workspace">
        <Chart symbolId={symbolId} tf={tf} symbol={symbol} epoch={epoch} onTimeframe={setTf} />
        <Watchlist selectedId={symbolId} onSelect={setSymbol} />
      </main>
      <StatusBar path={buildChartPath(symbolId, tf)} />
    </div>
  );
}
