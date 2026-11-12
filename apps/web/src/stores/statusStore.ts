import type { BinanceStatus } from '@scalphelper/shared';
import { create } from 'zustand';

interface StatusState {
  /** null until the first connection attempt has finished. */
  backendUp: boolean | null;
  binance: BinanceStatus;
  /** Goes up each time data may have been missed (a reconnect), so the chart reloads. */
  epoch: number;
  setBackendUp(up: boolean): void;
  setBinance(status: BinanceStatus): void;
}

export const useStatusStore = create<StatusState>((set) => ({
  backendUp: null,
  binance: 'reconnecting',
  epoch: 0,
  setBackendUp: (up) => set((s) => ({ backendUp: up, epoch: up && s.backendUp === false ? s.epoch + 1 : s.epoch })),
  setBinance: (status) => set((s) => ({ binance: status, epoch: status === 'up' && s.binance === 'reconnecting' && s.backendUp ? s.epoch + 1 : s.epoch })),
}));
