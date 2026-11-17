import { useEffect, useRef } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { conditionLine } from '../lib/alertDelivery';
import type { AlertsState } from '../stores/alertsStore';

const SHOWN = 3;
const TOAST_MS = 8000;

/** Alert toasts in the top-right corner: the newest three, each for 8 s. A click opens the coin. */
export function Toasts({ store, onOpen, onAck }: { store: StoreApi<AlertsState>; onOpen(symbol: string): void; onAck(seq: number): void }) {
  const toasts = useStore(store, (s) => s.toasts);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    for (const toast of toasts) {
      if (timers.current.has(toast.id)) continue;
      timers.current.set(
        toast.id,
        setTimeout(() => {
          timers.current.delete(toast.id);
          store.getState().dismissToast(toast.id);
        }, TOAST_MS),
      );
    }
  }, [toasts, store]);
  useEffect(() => {
    const running = timers.current;
    return () => {
      for (const timer of running.values()) clearTimeout(timer);
      running.clear();
    };
  }, []);

  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="region" aria-label="Alerts">
      {toasts.slice(0, SHOWN).map((toast) => (
        <button
          key={toast.id}
          type="button"
          className="toast"
          onClick={() => {
            store.getState().dismissToast(toast.id);
            if (toast.symbol) onOpen(toast.symbol);
            if (toast.seq !== undefined) onAck(toast.seq);
          }}
        >
          <span className="toast-title">{toast.title}</span>
          {toast.lines?.map((line) => (
            <span key={line.label} className={`toast-line ${line.held === true ? 'held' : 'not-held'}`}>
              {conditionLine(line)}
            </span>
          ))}
        </button>
      ))}
    </div>
  );
}
