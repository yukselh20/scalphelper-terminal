import { formatPrice, lastStop, toBinanceSymbol, type TradeSide } from '@scalphelper/shared';
import { createStore } from 'zustand';
import { moveTradeStop } from './lib/api';
import { alertsStore } from './stores/alertsStore';
import { journalStore } from './stores/journalStore';
import { useWatchlistStore } from './stores/watchlistStore';

/** Moves the stop of an open trade, from a chart or the Journal panel. Rejects with the server's reason. */
export async function moveStop(id: string, stop: number): Promise<void> {
  const trade = await moveTradeStop(id, stop);
  await journalStore.getState().refresh();
  const decimals = useWatchlistStore.getState().symbols[trade.symbol]?.priceDecimals ?? 4;
  alertsStore.getState().pushToast({
    title: `${toBinanceSymbol(trade.symbol)} ${trade.mode} ${trade.side}: stop ${formatPrice(lastStop(trade), decimals)} from the next minute on${trade.mode === 'real' ? '. Move it at the exchange yourself' : ''}`,
  });
}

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
