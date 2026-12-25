import { isOpen } from '@scalphelper/shared';
import { useStore, type StoreApi } from 'zustand';
import type { JournalState } from '../stores/journalStore';

/** The trade journal. It records and measures; it never places an order. */
export function JournalPanel({ store }: { store: StoreApi<JournalState> }) {
  const trades = useStore(store, (s) => s.trades);
  return <div className="journal-panel">{trades.length === 0 ? <p className="muted">No trade logged yet.</p> : <p>{trades.filter(isOpen).length} open</p>}</div>;
}
