import { FUTURES_LIST_ID, SIGNALS_LIST_ID, type MarketFilter, type SymbolList } from '@scalphelper/shared';
import { useMemo, useState } from 'react';
import { useStore, type StoreApi } from 'zustand';
import type { TabsState } from '../stores/tabsStore';
import { selectListRows, useWatchlistStore } from '../stores/watchlistStore';
import { ConfirmDialog, PromptDialog } from './Dialogs';
import { Menu } from './Menu';
import { Watchlist } from './Watchlist';
import { WatchTable } from './WatchTable';

interface Props {
  store: StoreApi<TabsState>;
  /** The active tab's coin. */
  selectedId: string;
  onSelect(id: string): void;
  onOpenTab(id: string): void;
  marketFilter: MarketFilter;
  onMarketFilter(filter: MarketFilter): void;
}

type Asking = { kind: 'create' } | { kind: 'rename'; list: SymbolList } | { kind: 'delete'; list: SymbolList } | { kind: 'clear'; list: SymbolList };

/** The futures watchlist, Signals and the user's named lists, one tab each. */
export function ListsPanel({ store, selectedId, onSelect, onOpenTab, marketFilter, onMarketFilter }: Props) {
  const lists = useStore(store, (s) => s.file.lists);
  const activeListId = useStore(store, (s) => s.file.activeListId);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const actions = store.getState();
  const viewed = activeListId === FUTURES_LIST_ID ? undefined : lists.find((l) => l.id === activeListId);

  const ask = (next: Asking | null) => {
    setError(null);
    setAsking(next);
  };
  const named = (fn: (name: string) => string | null) => (name: string) => {
    const problem = fn(name);
    if (problem) setError(problem);
    else ask(null);
  };

  return (
    <section className="lists-panel">
      <div className="list-strip">
        <div role="tablist" aria-label="Lists" className="list-tabs">
          <button type="button" role="tab" aria-selected={!viewed} className={`list-tab${viewed ? '' : ' active'}`} onClick={() => actions.setActiveList(FUTURES_LIST_ID)}>
            Futures
          </button>
          {lists.map((list) => (
            <span key={list.id} className={`list-tab-wrap${list.id === viewed?.id ? ' active' : ''}`}>
              <button type="button" role="tab" aria-selected={list.id === viewed?.id} className={`list-tab${list.id === viewed?.id ? ' active' : ''}`} onClick={() => actions.setActiveList(list.id)}>
                {list.name}
              </button>
              {list.id !== SIGNALS_LIST_ID && (
                <Menu
                  label="▾"
                  ariaLabel={`${list.name} list actions`}
                  className="list-tab-menu"
                  items={[
                    { id: 'rename', label: 'Rename…' },
                    { id: 'delete', label: 'Delete' },
                  ]}
                  onPick={(id) => ask(id === 'rename' ? { kind: 'rename', list } : { kind: 'delete', list })}
                />
              )}
            </span>
          ))}
        </div>
        <button type="button" className="tab-add" aria-label="New list" title="New list" onClick={() => ask({ kind: 'create' })}>
          +
        </button>
      </div>
      {viewed ? (
        <UserList key={viewed.id} store={store} list={viewed} selectedId={selectedId} onSelect={onSelect} onOpenTab={onOpenTab} onClear={() => ask({ kind: 'clear', list: viewed })} />
      ) : (
        <Watchlist selectedId={selectedId} onSelect={onSelect} onOpenTab={onOpenTab} marketFilter={marketFilter} onMarketFilter={onMarketFilter} />
      )}
      {asking?.kind === 'create' && <PromptDialog title="New list" error={error} onSubmit={named((name) => actions.createList(name))} onClose={() => ask(null)} />}
      {asking?.kind === 'rename' && (
        <PromptDialog title={`Rename ${asking.list.name}`} initial={asking.list.name} error={error} onSubmit={named((name) => actions.renameList(asking.list.id, name))} onClose={() => ask(null)} />
      )}
      {asking?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete ${asking.list.name}?`}
          body={`The list and its ${asking.list.symbols.length} symbols are removed.`}
          confirmLabel="Delete"
          onConfirm={() => {
            actions.deleteList(asking.list.id);
            ask(null);
          }}
          onClose={() => ask(null)}
        />
      )}
      {asking?.kind === 'clear' && (
        <ConfirmDialog
          title={`Clear ${asking.list.name}?`}
          body={`All ${asking.list.symbols.length} symbols are removed from the list.`}
          confirmLabel="Clear"
          onConfirm={() => {
            actions.clearList(asking.list.id);
            ask(null);
          }}
          onClose={() => ask(null)}
        />
      )}
    </section>
  );
}

function UserList({ store, list, selectedId, onSelect, onOpenTab, onClear }: { store: StoreApi<TabsState>; list: SymbolList; selectedId: string; onSelect(id: string): void; onOpenTab(id: string): void; onClear(): void }) {
  const rows = useWatchlistStore((s) => s.rows);
  const symbols = useWatchlistStore((s) => s.symbols);
  const listSort = useWatchlistStore((s) => s.listSort);
  const frozenOrder = useWatchlistStore((s) => s.frozenOrder);
  const highlightId = useWatchlistStore((s) => s.highlightId);
  const setListSort = useWatchlistStore((s) => s.setListSort);
  const [text, setText] = useState('');
  const [notFound, setNotFound] = useState<string[]>([]);
  const items = useMemo(() => selectListRows({ rows, symbols, listSort, frozenOrder }, list), [rows, symbols, listSort, frozenOrder, list]);
  const actions = store.getState();

  const add = () => {
    if (!text.trim()) return;
    const result = actions.pasteIntoList(list.id, text);
    setNotFound(result.notFound);
    setText('');
  };

  return (
    <section className="watchlist user-list">
      <div className="paste-box">
        <textarea
          aria-label="Paste symbols"
          placeholder="Paste symbols: THE, WLD, $PEPE …"
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              add();
            }
          }}
        />
        <button type="button" onClick={add}>
          Add
        </button>
      </div>
      <header className="wl-toolbar">
        <span className="wl-count">{list.symbols.length}</span>
        {notFound.length > 0 && <span className="paste-notfound">Not found: {notFound.join(', ')}</span>}
        <span className="spacer" />
        {listSort && (
          <button type="button" className="wl-button" onClick={() => setListSort(null)}>
            Pasted order
          </button>
        )}
        <button type="button" className="wl-button" disabled={list.symbols.length === 0} onClick={onClear}>
          Clear
        </button>
      </header>
      <WatchTable
        ariaLabel={`${list.name} list`}
        items={items}
        markedId={highlightId ?? selectedId}
        sort={listSort}
        onSort={setListSort}
        onSelect={onSelect}
        onOpenTab={onOpenTab}
        onRemove={(id) => actions.removeFromList(list.id, id)}
        emptyText="Paste symbols above to fill this list."
      />
    </section>
  );
}
