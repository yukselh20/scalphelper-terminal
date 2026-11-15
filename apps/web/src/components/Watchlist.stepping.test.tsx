import type { SymbolInfo, WatchRow } from '@scalphelper/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { selectVisibleRows, useWatchlistStore } from '../stores/watchlistStore';
import { Watchlist } from './Watchlist';

// jsdom has no layout, so give the scroll container a size or the virtual list renders no rows.
const proto = Element.prototype;
const original = { height: Object.getOwnPropertyDescriptor(proto, 'clientHeight'), width: Object.getOwnPropertyDescriptor(proto, 'clientWidth') };
beforeAll(() => {
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 600 });
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 500 });
});
afterAll(() => {
  if (original.height) Object.defineProperty(proto, 'clientHeight', original.height);
  if (original.width) Object.defineProperty(proto, 'clientWidth', original.width);
});

const sym = (id: string, kind: 'crypto' | 'tradfi' = 'crypto'): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind });
const row = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({ id, price: null, chgPct: null, volUsd: null, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch });
const wl = () => useWatchlistStore.getState();

beforeEach(() => {
  window.history.replaceState(null, '', '/');
  wl().reset();
  wl().setSymbols([sym('BTCUSDT_PERP'), sym('ETHUSDT_PERP'), sym('SOLUSDT_PERP'), sym('XAUUSDT_PERP', 'tradfi')]);
  wl().applyBatch(true, [
    row('BTCUSDT_PERP', { price: 73819.12, volUsd: 400 }),
    row('ETHUSDT_PERP', { price: 2510.5, volUsd: 300 }),
    row('SOLUSDT_PERP', { price: 150, volUsd: 200 }),
    row('XAUUSDT_PERP', { price: 4100, volUsd: 900 }),
  ]);
});
afterEach(cleanup);

describe('watchlist rows: market filter and frozen order', () => {
  const ids = (filter: 'crypto' | 'tradfi' | 'all') => selectVisibleRows({ ...wl(), marketFilter: filter }).map((r) => r.id);

  it('filters by kind', () => {
    expect(ids('all')).toEqual(['XAUUSDT_PERP', 'BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    expect(ids('crypto')).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    expect(ids('tradfi')).toEqual(['XAUUSDT_PERP']);
  });

  it('shows a row whose symbol details have not arrived under Crypto and All only', () => {
    wl().applyBatch(false, [row('NEWUSDT_PERP', { volUsd: 1 })]);
    expect(ids('crypto')).toContain('NEWUSDT_PERP');
    expect(ids('tradfi')).not.toContain('NEWUSDT_PERP');
  });

  it('keeps every row in place while the order is frozen, however the values move', () => {
    wl().freezeOrder(ids('crypto'));
    wl().applyBatch(false, [row('SOLUSDT_PERP', { volUsd: 999 }), row('BTCUSDT_PERP', { volUsd: 1 })]);
    expect(ids('crypto')).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    expect(selectVisibleRows({ ...wl(), marketFilter: 'crypto' })[2]!.volUsd).toBe(999); // values still update
    wl().releaseOrder();
    expect(ids('crypto')).toEqual(['SOLUSDT_PERP', 'ETHUSDT_PERP', 'BTCUSDT_PERP']);
  });

  it('drops vanished rows from a frozen order and puts new ones at the end', () => {
    wl().freezeOrder(ids('crypto'));
    wl().applyBatch(true, [row('ETHUSDT_PERP', { volUsd: 1 }), row('BTCUSDT_PERP', { volUsd: 2 }), row('WLDUSDT_PERP', { volUsd: 5000 })]);
    expect(ids('crypto')).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'WLDUSDT_PERP']);
  });

  it('releases the frozen order at once on a sort or search change', () => {
    wl().freezeOrder(ids('crypto'));
    wl().setSort('price');
    expect(wl().frozenOrder).toBeNull();
    wl().freezeOrder(ids('crypto'));
    wl().setSearch('b');
    expect(wl().frozenOrder).toBeNull();
  });
});

describe('Watchlist: toggle, tabs from clicks, highlight', () => {
  const setup = (filter: 'crypto' | 'tradfi' | 'all' = 'crypto') => {
    const handlers = { onSelect: vi.fn(), onOpenTab: vi.fn(), onMarketFilter: vi.fn() };
    render(<Watchlist selectedId="BTCUSDT_PERP" marketFilter={filter} {...handlers} />);
    return handlers;
  };
  const names = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);
  const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });

  it('shows the filtered list and its count, and which filter is on', () => {
    setup('crypto');
    expect(names()).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    expect(screen.getByText('3')).toBeTruthy();
    const group = screen.getByRole('group', { name: 'Market' });
    expect(within(group).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['Crypto', 'true'], ['TradFi', 'false'], ['All', 'false']]);
  });

  it('asks for another filter when its button is clicked', async () => {
    const h = setup('crypto');
    await userEvent.click(screen.getByRole('button', { name: 'TradFi' }));
    expect(h.onMarketFilter).toHaveBeenCalledWith('tradfi');
  });

  it('shows TradFi only under TradFi', () => {
    setup('tradfi');
    expect(names()).toEqual(['XAUUSDT']);
  });

  it('a click loads the coin; Ctrl+click and middle-click open a tab instead', async () => {
    const h = setup();
    await userEvent.click(rowOf('ETHUSDT'));
    expect(h.onSelect).toHaveBeenCalledWith('ETHUSDT_PERP');
    fireEvent.click(rowOf('SOLUSDT'), { ctrlKey: true });
    fireEvent(rowOf('ETHUSDT'), new MouseEvent('auxclick', { bubbles: true, button: 1 }));
    fireEvent(rowOf('ETHUSDT'), new MouseEvent('auxclick', { bubbles: true, button: 2 })); // right click: nothing
    expect(h.onOpenTab.mock.calls).toEqual([['SOLUSDT_PERP'], ['ETHUSDT_PERP']]);
    expect(h.onSelect).toHaveBeenCalledTimes(1);
  });

  it('marks the highlighted row while a key is held, otherwise the active coin', () => {
    setup();
    expect(rowOf('BTCUSDT').getAttribute('aria-selected')).toBe('true');
    act(() => wl().setHighlight('SOLUSDT_PERP'));
    expect(rowOf('SOLUSDT').getAttribute('aria-selected')).toBe('true');
    expect(rowOf('BTCUSDT').getAttribute('aria-selected')).toBe('false');
  });

  it('scrolls the list to keep the highlighted row in view', () => {
    // 200 rows of 28 px in a 600 px list: row 150 is far below the fold.
    const ids = Array.from({ length: 200 }, (_, i) => `C${String(i).padStart(3, '0')}USDT_PERP`);
    act(() => {
      wl().setSymbols(ids.map((id) => sym(id)));
      wl().applyBatch(true, ids.map((id, i) => row(id, { volUsd: 1000 - i })));
    });
    const scrollTo = vi.fn();
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo');
    const hadHeight = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollHeight');
    Object.defineProperty(Element.prototype, 'scrollTo', { configurable: true, value: scrollTo });
    // jsdom has no layout: without a scroll height the list believes it cannot scroll at all.
    Object.defineProperty(Element.prototype, 'scrollHeight', { configurable: true, get: () => 200 * 28 });
    try {
      render(<Watchlist selectedId={ids[0]!} onSelect={() => {}} marketFilter="crypto" />);
      scrollTo.mockClear();
      act(() => wl().setHighlight(ids[150]!));
      expect(scrollTo).toHaveBeenCalled();
      const top = (scrollTo.mock.calls.at(-1)![0] as { top: number }).top;
      // Far enough that row 150 (at 4200 px) is inside the 600 px window.
      expect(top).toBeGreaterThanOrEqual(150 * 28 + 28 - 600);
      expect(top).toBeLessThanOrEqual(150 * 28);
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollTo', had);
      else delete (Element.prototype as { scrollTo?: unknown }).scrollTo;
      if (hadHeight) Object.defineProperty(Element.prototype, 'scrollHeight', hadHeight);
    }
  });
});
