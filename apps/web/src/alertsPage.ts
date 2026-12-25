import { browserChannel, browserNotify, createDelivery, type Delivery } from './lib/alertDelivery';
import { createAlert, deleteAlert, importAlerts, updateAlert } from './lib/api';
import type { AlertsActions } from './components/AlertsPanel';
import { openTradeForm } from './journalPage';
import { alertsStore } from './stores/alertsStore';
import { tabsStore } from './stores/tabsStore';

// The page's alert wiring, shared by the app frame, the Alerts panel and the chart panes.

/** Opens a coin from an alert exactly as a watchlist click does. */
export const openAlertCoin = (symbol: string) => tabsStore.getState().loadCoin(symbol);
export const ackAlerts = (seq: number) => void alertsStore.getState().ack(seq).catch(() => {});

let delivery: Delivery | null = null;
/** The page's one alert delivery, made on first use (it opens a BroadcastChannel). */
export function alertDelivery(): Delivery {
  delivery ??= createDelivery({
    store: alertsStore,
    open: openAlertCoin,
    ack: ackAlerts,
    focus: () => window.focus(),
    now: () => Date.now(),
    channel: browserChannel('scalphelper-alerts'),
    audio: () => new AudioContext(),
    notify: browserNotify(),
  });
  return delivery;
}

/** What the Alerts panel does with the server and the page. */
export const alertsActions: AlertsActions = {
  createAlert,
  updateAlert,
  deleteAlert,
  importAlerts,
  askPermission: () => alertDelivery().askPermission(),
  open: openAlertCoin,
  logTrade: (symbol, alertSeq) => openTradeForm({ symbol, ...(alertSeq !== undefined ? { alertSeq } : {}) }),
};

