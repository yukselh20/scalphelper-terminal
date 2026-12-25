import type { TradeSide } from '@scalphelper/shared';
import { createStore } from 'zustand';

// The page's one log form: the chart panes, the Alerts panel and the Journal panel open it.

export interface TradeDraft {
  symbol: string;
  side?: TradeSide;
  stop?: number;
  /** The alert history entry it is logged from. */
  alertSeq?: number;
}

export const tradeFormStore = createStore<{ draft: TradeDraft | null }>(() => ({ draft: null }));
export const openTradeForm = (draft: TradeDraft) => tradeFormStore.setState({ draft });
export const closeTradeForm = () => tradeFormStore.setState({ draft: null });
