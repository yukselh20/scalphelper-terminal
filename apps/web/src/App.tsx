import { PANEL_IDS, activeLayout, activeTab, type Fundamentals, type Health, type PanelRecord, type ServerMsg, type SymbolInfo, type TradeInput, toBinanceSymbol } from '@scalphelper/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { alertDelivery, alertsActions, ackAlerts, openAlertCoin } from './alertsPage';
import { BEAT_MS } from './lib/alertDelivery';
import { AlertsPanel } from './components/AlertsPanel';
import { ChecklistPanel } from './components/ChecklistPanel';
import { CoinTabPanel } from './components/CoinTabPanel';
import { DockFrame } from './components/DockFrame';
import { ListsPanel } from './components/ListsPanel';
import { PlaceholderPanel } from './components/PlaceholderPanel';
import { ReferencePanel } from './components/ReferencePanel';
import { StatusBar } from './components/StatusBar';
import { Toasts } from './components/Toasts';
import { TopBar } from './components/TopBar';
import { api, apiSend, closeTrade, logTrade, voidTrade } from './lib/api';
import { createAppStepper } from './lib/appStepper';
import { chartFeed } from './lib/chartFeed';
import { createCrosshairHub } from './lib/crosshair';
import { installGlobalStepping } from './lib/globalKeys';
import { buildCoinPath } from './lib/route';
import { buildView, hasOverviewPanel, listWindow } from './lib/view';
import { createWorkspaceSync } from './lib/workspaceSync';
import { connectBackend, type Backend } from './socket';
import { alertsStore } from './stores/alertsStore';
import { journalStore } from './stores/journalStore';
import { JournalPanel, type JournalActions } from './components/JournalPanel';
import { TradeForm } from './components/TradeForm';
import { closeTradeForm, moveStop, openTradeForm, tradeFormStore } from './journalPage';
import { useStore } from 'zustand';
import { createOverviewGate, useOverviewStore } from './stores/overviewStore';
import { useStatusStore } from './stores/statusStore';
import { newId, onWorkspaceChange, tabsStore, useTabsStore } from './stores/tabsStore';
import { selectListOrder, unknownSymbolIds, useWatchlistStore } from './stores/watchlistStore';

const HEALTH_POLL_MS = 5000;
/** The CoinGecko table is read again this often; the server refreshes it on the same schedule. */
const FUNDAMENTALS_POLL_MS = 30 * 60_000;
const FUNDAMENTALS_RETRY_MS = 60_000;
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

/**
 * Sound is unlocked by the first press anywhere; the focused window delivers alerts, holding the
 * lease with a beat every 3 s and handing it over when the page goes away.
 */
function installAlertListeners(): () => void {
  const onPointer = () => {
    if (!alertsStore.getState().soundUnlocked) void alertDelivery().unlockAudio();
  };
  const onFocus = () => alertDelivery().focusClaim();
  const onHide = () => alertDelivery().release();
  const beat = window.setInterval(() => alertDelivery().tick(), BEAT_MS);
  window.addEventListener('pointerdown', onPointer, true);
  window.addEventListener('focus', onFocus);
  window.addEventListener('pagehide', onHide);
  return () => {
    window.clearInterval(beat);
    window.removeEventListener('pointerdown', onPointer, true);
    window.removeEventListener('focus', onFocus);
    window.removeEventListener('pagehide', onHide);
  };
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
    case 'depth':
    case 'spot':
    case 'fundamentals':
      useOverviewStore.getState().onMessage(message);
      break;
    case 'alertFired':
      alertsStore.getState().onFired(message);
      alertDelivery().deliver(message.entries, message.groupTitle);
      break;
    case 'alertMissed':
      // Shown as a count and in the history: no toast, sound or notification for old alerts.
      alertsStore.getState().onMissed(message);
      break;
    case 'alertRules':
      alertsStore.getState().onRules(message.rev).catch(() => {});
      break;
    case 'journal':
      void journalStore.getState().refresh();
      break;
    case 'error':
      console.warn('Backend rejected a message:', message.message);
      break;
  }
}

/** Names the Market Overview coin 300 ms after a switch, like the checklist; one per page. */
const overviewGate = createOverviewGate({ setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }, (id) =>
  useOverviewStore.getState().setOverview(id),
);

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

/** localStorage, or nothing where the browser refuses it (the calls are guarded in workspaceSync). */
const browserStorage = (): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> => {
  try {
    return window.localStorage;
  } catch {
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
};

/** Loads the workspace from the server and saves every change back. One per page. */
const workspaceSync = createWorkspaceSync({
  request: async (method, body, keepalive) => {
    // Until the workspace is loaded there is no WebSocket yet: these requests tell the loading screen
    // whether the backend is there. Afterwards the WebSocket alone decides (it drives the reloads).
    const loading = !tabsStore.getState().loaded;
    try {
      const reply = await apiSend(method, '/api/v1/workspace', body, keepalive);
      if (loading && reply.status < 500) useStatusStore.getState().setBackendUp(true);
      return reply;
    } catch (err) {
      if (loading) useStatusStore.getState().setBackendUp(false);
      throw err;
    }
  },
  local: browserStorage(),
  getFile: () => tabsStore.getState().file,
  hydrate: (file) => tabsStore.getState().hydrate(file),
  setRev: (rev) => tabsStore.getState().setRev(rev),
  notify: (message) => useStatusStore.getState().setWorkspaceNote(message),
  newId,
});
onWorkspaceChange(() => workspaceSync.changed());
let syncStarted = false;

function startWorkspaceSync(): void {
  if (syncStarted) return;
  syncStarted = true;
  void workspaceSync.start();
  // Closing the window, or leaving it in the background (where a phone or the browser may discard it).
  window.addEventListener('pagehide', () => workspaceSync.flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') workspaceSync.flush();
  });
}

const journalActions: JournalActions = {
  close: closeTrade,
  voidTrade,
  moveStop,
  open: openAlertCoin,
  logTrade: () => openTradeForm({ symbol: activeTab(tabsStore.getState().workspace).symbolId }),
};

/** The log form, over everything, while a chart or a panel asked for it. */
function LogTrade() {
  const draft = useStore(tradeFormStore, (s) => s.draft);
  if (!draft) return null;
  const usedTags = [...new Set(journalStore.getState().trades.flatMap((t) => t.tags))];
  const onLog = async (trade: TradeInput) => {
    const saved = await logTrade(trade);
    alertsStore.getState().pushToast({ title: `Logged ${saved.mode} ${saved.side} ${toBinanceSymbol(saved.symbol)} at ${saved.entry}` });
    return saved;
  };
  return <TradeForm key={`${draft.symbol}|${draft.stop}|${draft.alertSeq}`} draft={draft} usedTags={usedTags} onLog={onLog} onClose={closeTradeForm} />;
}

/** Nothing is drawn before the saved workspace has arrived, so nothing is saved over it either. */
export function App() {
  const loaded = useTabsStore((s) => s.loaded);
  const offline = useStatusStore((s) => s.backendUp === false);
  useEffect(startWorkspaceSync, []);
  if (!loaded) {
    return (
      <div className="app loading" role="status">
        {offline ? 'Backend offline. Waiting for it to load the workspace…' : 'Loading workspace…'}
      </div>
    );
  }
  return <Trading />;
}

function Trading() {
  const workspace = useTabsStore((s) => s.workspace);
  const recentTabIds = useTabsStore((s) => s.recentTabIds);
  const reference = useTabsStore((s) => activeLayout(s.file).state.reference);
  const preloadTarget = useWatchlistStore((s) => s.preloadTarget);
  const epoch = useStatusStore((s) => s.epoch);
  const offline = useStatusStore((s) => s.backendUp === false);
  const backendRef = useRef<Backend | null>(null);
  const crosshair = useMemo(() => createCrosshairHub(), []);
  const stepping = useMemo(() => createAppStepper(tabsStore), []);
  const coin = activeTab(workspace).symbolId;
  // In a user list the coins after the active one are kept warm. Joined into one string so the
  // view is sent again only when the window really moves, not on every price update.
  const viewedList = useTabsStore((s) => s.file.lists.find((l) => l.id === s.file.activeListId));
  const windowKey = useWatchlistStore((s) => (viewedList ? listWindow(selectListOrder(s, viewedList), coin).join(',') : ''));
  const windowIds = useMemo(() => (windowKey ? windowKey.split(',') : []), [windowKey]);
  const overview = useOverviewStore((s) => s.overviewId);
  // The overview coin is served (depth book, spot polling, website) only while the panel is in the layout.
  const overviewOpen = useTabsStore((s) => hasOverviewPanel(activeLayout(s.file).state.panels));
  const [reveal, setReveal] = useState<{ panelId: string; seq: number } | undefined>(undefined);
  // The bell opens the Alerts panel: back into the layout if it was closed, and to the front of its group.
  const openAlerts = useCallback(() => {
    tabsStore.getState().restorePanel('alerts');
    setReveal((r) => ({ panelId: PANEL_IDS.alerts, seq: (r?.seq ?? 0) + 1 }));
  }, []);

  useEffect(() => {
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const backend = connectBackend({
      url: `${scheme}://${window.location.host}/ws`,
      onMessage: handleMessage,
      onConnection: (up) => {
        useStatusStore.getState().setBackendUp(up);
        if (up) {
          workspaceSync.online();
          void loadReferenceData(() => backend.resend());
          alertsStore.getState().refresh().catch(() => {});
          void journalStore.getState().refresh();
        }
      },
    });
    backendRef.current = backend;
    alertDelivery();
    const removeAlertListeners = installAlertListeners();
    const { workspace: ws, recentTabIds: recent, file } = tabsStore.getState();
    backend.view(
      buildView({
        workspace: ws,
        reference: activeLayout(file).state.reference,
        preloadTarget: useWatchlistStore.getState().preloadTarget,
        listWindow: [],
        recentTabIds: recent,
        overview: useOverviewStore.getState().overviewId,
        overviewOpen: hasOverviewPanel(activeLayout(file).state.panels),
      }),
    );

    const onPopState = () => tabsStore.getState().syncFromLocation();
    window.addEventListener('popstate', onPopState);
    const healthTimer = setInterval(() => {
      if (useStatusStore.getState().backendUp) api<Health>('/api/v1/health').then(applyHealth, () => {});
    }, HEALTH_POLL_MS);
    // The CoinGecko table: at start, then every 30 minutes; a failed read is tried again after 60 s.
    let fundamentalsTimer: ReturnType<typeof setTimeout> | null = null;
    const readFundamentals = () => {
      api<Fundamentals[]>('/api/v1/fundamentals').then(
        (list) => {
          useOverviewStore.getState().setTable(list, Date.now());
          fundamentalsTimer = setTimeout(readFundamentals, FUNDAMENTALS_POLL_MS);
        },
        () => {
          fundamentalsTimer = setTimeout(readFundamentals, FUNDAMENTALS_RETRY_MS);
        },
      );
    };
    readFundamentals();
    return () => {
      clearInterval(healthTimer);
      if (fundamentalsTimer) clearTimeout(fundamentalsTimer);
      window.removeEventListener('popstate', onPopState);
      removeAlertListeners();
      backend.close();
      backendRef.current = null;
    };
  }, []);

  // The server is told what is on screen and what to keep warm whenever either changes.
  useEffect(() => {
    backendRef.current?.view(buildView({ workspace, reference, preloadTarget, listWindow: windowIds, recentTabIds, overview, overviewOpen }));
  }, [workspace, reference, recentTabIds, preloadTarget, windowIds, overview, overviewOpen]);

  // Closed, the panel gets no more depth or spot: what it last had must not be shown when it reopens.
  useEffect(() => {
    if (!overviewOpen) useOverviewStore.getState().clearLive();
  }, [overviewOpen]);

  // The overview coin follows the active tab's coin, 300 ms after it last changed.
  useEffect(() => {
    overviewGate.show(coin);
  }, [coin]);

  // Up / Down step through the watchlist from anywhere in the app.
  useEffect(() => {
    const remove = installGlobalStepping(window, stepping.stepper);
    return () => {
      remove();
      stepping.stepper.dispose();
    };
  }, [stepping]);

  const renderPanel = useCallback(
    (panel: PanelRecord) => {
      switch (panel.kind) {
        case 'coinTabs':
          return <CoinTabPanel store={tabsStore} epoch={epoch} crosshair={crosshair} />;
        case 'lists':
          return <ListsPanel store={tabsStore} selectedId={coin} onSelect={stepping.select} onOpenTab={stepping.openTab} marketFilter={workspace.settings.marketFilter} onMarketFilter={stepping.setMarketFilter} />;
        case 'reference':
          return <ReferencePanel store={tabsStore} panelId={panel.id} epoch={epoch} crosshair={crosshair} />;
        case 'marketOverview':
          return <ChecklistPanel />;
        case 'news':
          return <PlaceholderPanel text="News arrives in a later milestone" />;
        case 'alerts':
          return <AlertsPanel store={alertsStore} tabs={tabsStore} actions={alertsActions} />;
        case 'journal':
          return <JournalPanel store={journalStore} actions={journalActions} />;
      }
    },
    [epoch, crosshair, coin, stepping, workspace.settings.marketFilter],
  );

  return (
    <div className={offline ? 'app offline' : 'app'}>
      <TopBar store={tabsStore} onOpenAlerts={openAlerts} />
      <main className="workspace">
        <DockFrame store={tabsStore} renderPanel={renderPanel} reveal={reveal} />
      </main>
      <StatusBar path={buildCoinPath(coin)} />
      <LogTrade />
      <Toasts store={alertsStore} onOpen={openAlertCoin} onAck={ackAlerts} />
    </div>
  );
}
