import type { JournalReply, TradeView } from '@scalphelper/shared';
import { createStore, type StoreApi } from 'zustand';
import { getJournal } from '../lib/api';

export interface JournalState {
  /** Newest first. */
  trades: TradeView[];
  notices: string[];
  /** Binance's time minus this PC's clock, ms. */
  clockOffset: number;
  loaded: boolean;
  /** Why the last read failed; null after a good one. */
  problem: string | null;
  /** Reads the journal again. Calls during a read lead to one more read after it. */
  refresh(): Promise<void>;
}

export function createJournalStore(read: () => Promise<JournalReply>): StoreApi<JournalState> {
  let running: Promise<void> | null = null;
  let again = false;
  return createStore<JournalState>((set) => {
    const run = async () => {
      do {
        again = false;
        try {
          const { trades, notices, now } = await read();
          set({ trades, notices, loaded: true, problem: null, ...(now === null ? {} : { clockOffset: now - Date.now() }) });
        } catch (err) {
          set({ problem: err instanceof Error ? err.message : String(err) });
        }
      } while (again);
      running = null;
    };
    return {
      trades: [],
      notices: [],
      clockOffset: 0,
      loaded: false,
      problem: null,
      refresh: () => {
        if (running) again = true;
        else running = run();
        return running!;
      },
    };
  });
}

/** The page's one journal store. */
export const journalStore = createJournalStore(getJournal);
