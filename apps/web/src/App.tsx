import { activeTab, type Health, type ServerMsg, type SymbolInfo } from '@scalphelper/shared';
import { useEffect, useMemo, useRef } from 'react';
import { CoinTabPanel } from './components/CoinTabPanel';
import { StatusBar } from './components/StatusBar';
import { Watchlist } from './components/Watchlist';
import { api } from './lib/api';
import { createAppStepper } from './lib/appStepper';
import { chartFeed } from './lib/chartFeed';
import { createCrosshairHub } from './lib/crosshair';
import { installGlobalStepping } from './lib/globalKeys';
import { buildCoinPath } from './lib/route';
import { buildView } from './lib/view';
import { connectBackend, type Backend } from './socket';
import { useStatusStore } from './stores/statusStore';
import { tabsStore, useTabsStore } from './stores/tabsStore';
import { unknownSymbolIds, useWatchlistStore } from './stores/watchlistStore';

const HEALTH_POLL_MS = 5000;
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

function applyHealth(health: Health): void {
  useStatusStore.getState().setHealth(health);
  useWatchlistStore.getState().setOiWindowMin(health.oiWindowMin);
}

/**
 * Loads the symbol list. Right after the backend starts it may not have its symbols yet, and it
 * drops view entries for symbols it does not know, so `onReady` re-sends the view once the list
 * has arrived.
 */
async function loadReferenceData(onReady: () => void): Promise<void> {
  try {
    const [symbols, health] = await Promise.all([api<SymbolInfo[]>('/api/v1/symbols'), api<Health>('/api/v1/health')]);
    if (symbols.length === 0) throw new Error('symbol list not loaded yet');
    useWatchlistStore.getState().setSymbols(symbols);
    applyHealth(health);
    onReady();
  } catch {
    setTimeout(() => void loadReferenceData(onReady), 2000);
  }
}

export function App() {
  const workspace = useTabsStore((s) => s.workspace);
  const recentTabIds = useTabsStore((s) => s.recentTabIds);
  const preloadTarget = useWatchlistStore((s) => s.preloadTarget);
  const epoch = useStatusStore((s) => s.epoch);
  const offline = useStatusStore((s) => s.backendUp === false);
  const backendRef = useRef<Backend | null>(null);
  const crosshair = useMemo(() => createCrosshairHub(), []);
  const stepping = useMemo(() => createAppStepper(tabsStore), []);
  const coin = activeTab(workspace).symbolId;

  useEffect(() => {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const backend = connectBackend({
      url: `${scheme}://${window.location.host}/ws`,
      onMessage: handleMessage,
      onConnection: (up) => {
        useStatusStore.getState().setBackendUp(up);
        if (up) void loadReferenceData(() => backend.resend());
      },
    });
    backendRef.current = backend;
    const { workspace: ws, recentTabIds: recent } = tabsStore.getState();
    backend.view(buildView(ws, useWatchlistStore.getState().preloadTarget, recent));

    const onPopState = () => tabsStore.getState().syncFromLocation();
    window.addEventListener('popstate', onPopState);
    const healthTimer = setInterval(() => {
      if (useStatusStore.getState().backendUp) api<Health>('/api/v1/health').then(applyHealth, () => {});
    }, HEALTH_POLL_MS);
    return () => {
      clearInterval(healthTimer);
      window.removeEventListener('popstate', onPopState);
      backend.close();
      backendRef.current = null;
    };
  }, []);

  // The server is told what is on screen and what to keep warm whenever either changes.
  useEffect(() => {
    backendRef.current?.view(buildView(workspace, preloadTarget, recentTabIds));
  }, [workspace, recentTabIds, preloadTarget]);

  // Up / Down step through the watchlist from anywhere in the app.
  useEffect(() => {
    const remove = installGlobalStepping(window, stepping.stepper);
    return () => {
      remove();
      stepping.stepper.dispose();
    };
  }, [stepping]);

  return (
    <div className={offline ? 'app offline' : 'app'}>
      <main className="workspace">
        <CoinTabPanel store={tabsStore} epoch={epoch} crosshair={crosshair} />
        <Watchlist selectedId={coin} onSelect={stepping.select} onOpenTab={stepping.openTab} marketFilter={workspace.settings.marketFilter} onMarketFilter={stepping.setMarketFilter} />
      </main>
      <StatusBar path={buildCoinPath(coin)} />
    </div>
  );
}
