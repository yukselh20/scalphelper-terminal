import type { AlertCondition, AlertEntry, AlertRule, AlertStatus, ServerMsg } from '@scalphelper/shared';
import { createStore, useStore, type StoreApi } from 'zustand';
import { ackAlerts, getAlertHistory, getAlerts, type AlertsReply } from '../lib/api';

const MUTED_KEY = 'scalphelper.alerts.muted';
/** History entries kept in the browser (the server keeps 2,000). */
const HISTORY_KEPT = 500;

export interface Toast {
  id: number;
  title: string;
  symbol?: string;
  /** Acknowledged up to this seq when clicked. */
  seq?: number;
  /** A setup alert's conditions. */
  lines?: AlertCondition[];
}

export interface AlertsApi {
  getAlerts(): Promise<AlertsReply>;
  getAlertHistory(before?: number): Promise<AlertEntry[]>;
  ackAlerts(seq: number): Promise<void>;
}

export interface AlertsState {
  rules: AlertRule[];
  status: AlertStatus[];
  rev: number;
  notices: string[];
  /** Newest first. */
  history: AlertEntry[];
  /** Entries fired while no window was open and not yet acknowledged. */
  missed: number;
  missedSeqs: number[];
  toasts: Toast[];
  soundUnlocked: boolean;
  muted: boolean;
  permission: NotificationPermission | 'unsupported';
  refresh(): Promise<void>;
  loadHistory(before?: number): Promise<void>;
  onFired(msg: Extract<ServerMsg, { type: 'alertFired' }>): void;
  onMissed(msg: Extract<ServerMsg, { type: 'alertMissed' }>): void;
  onRules(rev: number): Promise<void>;
  ack(seq: number): Promise<void>;
  setMuted(muted: boolean): void;
  setSoundUnlocked(): void;
  setPermission(permission: NotificationPermission | 'unsupported'): void;
  pushToast(toast: Omit<Toast, 'id'>): number;
  dismissToast(id: number): void;
}

/** Entries merged by seq, newest first. */
function merged(history: AlertEntry[], added: AlertEntry[]): AlertEntry[] {
  const bySeq = new Map(history.map((e) => [e.seq, e]));
  for (const e of added) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => b.seq - a.seq).slice(0, HISTORY_KEPT);
}

/** The alerts as this window knows them: rules and status from REST, history and missed from the socket. */
export function createAlertsStore(deps: { api: AlertsApi; storage: () => Pick<Storage, 'getItem' | 'setItem'> | null }): StoreApi<AlertsState> {
  const readMuted = () => {
    try {
      return deps.storage()?.getItem(MUTED_KEY) === '1';
    } catch {
      return false;
    }
  };
  let toastId = 0;
  const seenNotices = new Set<string>();
  return createStore<AlertsState>((set, get) => ({
    rules: [],
    status: [],
    rev: -1,
    notices: [],
    history: [],
    missed: 0,
    missedSeqs: [],
    toasts: [],
    soundUnlocked: false,
    muted: readMuted(),
    permission: 'unsupported',
    refresh: async () => {
      const reply = await deps.api.getAlerts();
      set({ rules: reply.rules, status: reply.status, rev: reply.rev, notices: reply.notices });
      for (const notice of reply.notices) {
        if (seenNotices.has(notice)) continue;
        seenNotices.add(notice);
        get().pushToast({ title: notice });
      }
    },
    loadHistory: async (before) => {
      const page = await deps.api.getAlertHistory(before);
      set((s) => ({ history: before === undefined ? merged([], page) : merged(s.history, page) }));
    },
    onFired: (msg) => set((s) => ({ history: merged(s.history, msg.entries) })),
    onMissed: (msg) => set((s) => ({ missed: msg.count, missedSeqs: msg.entries.map((e) => e.seq), history: merged(s.history, msg.entries) })),
    onRules: async (rev) => {
      if (rev !== get().rev) await get().refresh();
    },
    ack: async (seq) => {
      set((s) => {
        const missedSeqs = s.missedSeqs.filter((n) => n > seq);
        return { missedSeqs, missed: missedSeqs.length };
      });
      await deps.api.ackAlerts(seq);
    },
    setMuted: (muted) => {
      set({ muted });
      try {
        deps.storage()?.setItem(MUTED_KEY, muted ? '1' : '0');
      } catch {
        // Not kept across reloads where the browser refuses storage.
      }
    },
    setSoundUnlocked: () => set({ soundUnlocked: true }),
    setPermission: (permission) => set({ permission }),
    pushToast: (toast) => {
      const id = ++toastId;
      set((s) => ({ toasts: [{ ...toast, id }, ...s.toasts] }));
      return id;
    },
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  }));
}

const browserStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

/** The page's one alerts store. */
export const alertsStore = createAlertsStore({ api: { getAlerts, getAlertHistory, ackAlerts }, storage: browserStorage });
export const useAlertsStore = <T>(selector: (s: AlertsState) => T) => useStore(alertsStore, selector);
