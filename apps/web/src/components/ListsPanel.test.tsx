import { defaultWorkspaceFile, type SymbolInfo, type WatchRow } from '@scalphelper/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobalStepping } from '../lib/globalKeys';
import { createTabsStore } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { ListsPanel } from './ListsPanel';

const sym = (base: string): SymbolInfo => ({ id: `${base}USDT_PERP`, exchange: 'binance', base, quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const row = (base: string, volUsd: number): WatchRow => ({ id: `${base}USDT_PERP`, price: 1, chgPct: null, volUsd, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null });

// The virtual rows need a size to render into.
const proto = HTMLElement.prototype;
const original = { height: Object.getOwnPropertyDescriptor(proto, 'clientHeight'), width: Object.getOwnPropertyDescriptor(proto, 'clientWidth') };
beforeEach(() => {
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 800 });
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 700 });
  window.history.replaceState(null, '', '/');
  const wl = useWatchlistStore.getState();
  wl.reset();
  wl.setSymbols(['BTC', 'THE', 'WLD', 'SOL'].map(sym));
  wl.applyBatch(true, [row('BTC', 400), row('THE', 100), row('WLD', 300), row('SOL', 200)]);
});
afterEach(() => {
  cleanup();
  if (original.height) Object.defineProperty(proto, 'clientHeight', original.height);
  if (original.width) Object.defineProperty(proto, 'clientWidth', original.width);
});

function setup(symbols: string[] = []) {
  const store = createTabsStore({ onChange: () => {} });
  let n = 0;
  const file = defaultWorkspaceFile(() => `id${++n}`);
  store.getState().hydrate({ ...file, lists: [{ id: 'signals', name: 'Signals', symbols }], activeListId: 'signals' });
  const onSelect = vi.fn();
  const onOpenTab = vi.fn();
  render(<ListsPanel store={store} selectedId="BTCUSDT_PERP" onSelect={onSelect} onOpenTab={onOpenTab} marketFilter="all" onMarketFilter={() => {}} />);
  return { store, onSelect, onOpenTab, symbols: () => store.getState().file.lists.find((l) => l.id === 'signals')!.symbols };
}
const shownRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);
const paste = async (text: string) => {
  await userEvent.type(screen.getByRole('textbox', { name: 'Paste symbols' }), text);
  await userEvent.click(screen.getByRole('button', { name: 'Add' }));
};

describe('ListsPanel', () => {
  it('has a tab for the futures watchlist, Signals and a + button', () => {
    setup();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Futures', 'Signals']);
    expect(screen.getByRole('button', { name: 'New list' })).toBeTruthy();
  });

  it('shows the futures watchlist on its tab', async () => {
    const { store } = setup();
    await userEvent.click(screen.getByRole('tab', { name: 'Futures' }));
    expect(store.getState().file.activeListId).toBe('futures');
    expect(screen.getByRole('table', { name: 'Futures watchlist' })).toBeTruthy();
  });

  it('adds pasted symbols and names what it did not find', async () => {
    setup();
    await paste('THE, WLD, XYZ');
    expect(shownRows()).toEqual(['THEUSDT', 'WLDUSDT']);
    expect(screen.getByText('Not found: XYZ')).toBeTruthy();
  });

  it('adds nothing twice', async () => {
    const { symbols } = setup(['THEUSDT_PERP']);
    await paste('THE');
    expect(symbols()).toEqual(['THEUSDT_PERP']);
  });

  it('adds with Ctrl+Enter, and Up / Down typed in the paste box do not step', async () => {
    const stepper = { keyDown: vi.fn(), keyUp: vi.fn() };
    const remove = installGlobalStepping(window, stepper);
    try {
      const { symbols } = setup();
      const box = screen.getByRole('textbox', { name: 'Paste symbols' });
      await userEvent.type(box, 'SOL{ArrowUp}{ArrowDown}');
      fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
      expect(symbols()).toEqual(['SOLUSDT_PERP']);
      expect(stepper.keyDown).not.toHaveBeenCalled();
    } finally {
      remove();
    }
  });

  it('clears the list only after confirming', async () => {
    const { symbols } = setup(['THEUSDT_PERP', 'WLDUSDT_PERP']);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(symbols()).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Clear' }));
    expect(symbols()).toEqual([]);
  });

  it('removes a row with its button, and the marked row with Delete', async () => {
    const { symbols } = setup(['THEUSDT_PERP', 'BTCUSDT_PERP', 'WLDUSDT_PERP']);
    await userEvent.click(screen.getByRole('button', { name: 'Remove THEUSDT' }));
    expect(symbols()).toEqual(['BTCUSDT_PERP', 'WLDUSDT_PERP']);
    fireEvent.keyDown(screen.getByRole('table'), { key: 'Delete' });
    expect(symbols()).toEqual(['WLDUSDT_PERP']);
  });

  it('greys a symbol Binance no longer lists, which cannot be loaded', async () => {
    const { onSelect } = setup(['GONEUSDT_PERP', 'THEUSDT_PERP']);
    const gone = screen.getByRole('row', { name: /GONEUSDT/ });
    expect(gone.className).toContain('unlisted');
    expect(within(gone).getAllByRole('cell')[1]!.textContent).toBe('–');
    await userEvent.click(gone);
    expect(onSelect).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('row', { name: /THEUSDT/ }));
    expect(onSelect).toHaveBeenCalledWith('THEUSDT_PERP');
  });

  it('sorts on a header click for a while, and "Pasted order" puts it back', async () => {
    setup(['THEUSDT_PERP', 'BTCUSDT_PERP', 'WLDUSDT_PERP']);
    expect(screen.queryByRole('button', { name: 'Pasted order' })).toBeNull();
    await userEvent.click(screen.getByRole('columnheader', { name: /Vol/ }));
    expect(shownRows()).toEqual(['BTCUSDT', 'WLDUSDT', 'THEUSDT']);
    await userEvent.click(screen.getByRole('button', { name: 'Pasted order' }));
    expect(shownRows()).toEqual(['THEUSDT', 'BTCUSDT', 'WLDUSDT']);
  });

  it('creates, renames and deletes a named list; Signals has neither rename nor delete', async () => {
    const { store } = setup();
    expect(screen.queryByRole('button', { name: 'Signals list actions' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New list' }));
    await userEvent.type(within(screen.getByRole('dialog')).getByRole('textbox'), 'Breakouts{Enter}');
    expect(screen.getByRole('tab', { name: 'Breakouts' }).getAttribute('aria-selected')).toBe('true');

    await userEvent.click(screen.getByRole('button', { name: 'Breakouts list actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const input = within(screen.getByRole('dialog')).getByRole('textbox');
    await userEvent.clear(input);
    await userEvent.type(input, 'Signals{Enter}');
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(/./);
    await userEvent.clear(input);
    await userEvent.type(input, 'Longs{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Longs' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Longs list actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(screen.queryByRole('tab', { name: 'Longs' })).toBeNull();
    expect(store.getState().file.activeListId).toBe('futures');
  });
});
