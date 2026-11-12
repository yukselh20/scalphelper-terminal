import type { ServerMsg } from '@scalphelper/shared';

export type ChartMsg = Extract<ServerMsg, { type: 'kline' | 'oi' }>;

const listeners = new Set<(message: ChartMsg) => void>();

/** Live kline and OI messages go straight to the chart, bypassing React state. */
export const chartFeed = {
  emit(message: ChartMsg): void {
    for (const listener of listeners) listener(message);
  },
  subscribe(listener: (message: ChartMsg) => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
