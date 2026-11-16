import type { BinanceStatus, Health } from '@scalphelper/shared';
import { create } from 'zustand';

interface StatusState {
  /** null until the first connection attempt has finished. */
  backendUp: boolean | null;
  binance: BinanceStatus;
  /** Last Binance status heard on the current backend connection; null until one arrives. */
  binanceHeard: BinanceStatus | null;
  /** Goes up each time live data may have been missed, so the chart reloads its history. */
  epoch: number;
  /** Latest answer of the backend's health route (polled every few seconds). */
  health: Health | null;
  /** Binance's request weight is at least 90 % used: slow loads are probably waiting for it. */
  throttled: boolean;
  /** A line about saving the workspace (a conflict, a refused save); null when there is nothing to say. */
  workspaceNote: string | null;
  setWorkspaceNote(note: string | null): void;
  setHealth(health: Health): void;
  setBackendUp(up: boolean): void;
  setBinance(status: BinanceStatus): void;
  reset(): void;
}

const initial = { backendUp: null as boolean | null, binance: 'reconnecting' as BinanceStatus, binanceHeard: null as BinanceStatus | null, epoch: 0, health: null as Health | null, throttled: false, workspaceNote: null as string | null };

export const useStatusStore = create<StatusState>((set) => ({
  ...initial,
  setBackendUp: (up) =>
    set((s) => {
      if (s.backendUp === up) return s;
      // Coming back after being unreachable: anything may have been missed.
      return { backendUp: up, binanceHeard: null, epoch: up && s.backendUp === false ? s.epoch + 1 : s.epoch };
    }),
  setBinance: (status) =>
    set((s) => ({
      binance: status,
      binanceHeard: status,
      // Only a drop we actually saw on this connection counts; the first "up" after connecting does not.
      epoch: status === 'up' && s.binanceHeard === 'reconnecting' ? s.epoch + 1 : s.epoch,
    })),
  setWorkspaceNote: (workspaceNote) => set({ workspaceNote }),
  setHealth: (health) => set({ health, throttled: health.weight ? health.weight.used >= health.weight.limit * 0.9 : false }),
  reset: () => set({ ...initial }),
}));
