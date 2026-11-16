import { toBinanceSymbol } from '@scalphelper/shared';
import { useEffect, useMemo, useState } from 'react';
import { useWatchlistStore } from '../stores/watchlistStore';

const MAX_SHOWN = 50;

/**
 * Picks a symbol by typing part of its name. A dialog, so the arrow keys never step the watchlist
 * while it is open (see globalKeys). Enter picks the first match, Escape closes.
 */
export function SymbolSearch({ onPick, onClose }: { onPick(symbolId: string): void; onClose(): void }) {
  const symbols = useWatchlistStore((s) => s.symbols);
  const [text, setText] = useState('');

  const matches = useMemo(() => {
    const typed = text.trim().toUpperCase();
    const all = Object.values(symbols).sort((a, b) => a.base.localeCompare(b.base));
    if (!typed) return all.slice(0, MAX_SHOWN);
    const starts = all.filter((s) => s.base.startsWith(typed) || toBinanceSymbol(s.id).startsWith(typed));
    const contains = all.filter((s) => !starts.includes(s) && toBinanceSymbol(s.id).includes(typed));
    return [...starts, ...contains].slice(0, MAX_SHOWN);
  }, [symbols, text]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Choose a symbol" className="dialog symbol-search">
        <input
          type="text"
          aria-label="Symbol"
          placeholder="Search symbol"
          autoFocus
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && matches[0]) {
              e.preventDefault();
              onPick(matches[0].id);
            }
          }}
        />
        <div role="listbox" aria-label="Symbols" className="symbol-search-list">
          {matches.map((s) => (
            <button key={s.id} type="button" role="option" aria-selected={false} onClick={() => onPick(s.id)}>
              {s.base}
            </button>
          ))}
          {matches.length === 0 && <p className="muted">No symbol matches “{text}”.</p>}
        </div>
      </div>
    </div>
  );
}
