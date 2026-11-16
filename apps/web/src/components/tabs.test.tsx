import type { SymbolInfo, WatchRow } from '@scalphelper/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCrosshairHub } from '../lib/crosshair';
import { createTabsStore } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { CoinTabPanel, gridRows } from './CoinTabPanel';

// The real pane draws on a canvas; here it only reports that it is mounted, and with what.
const mounted: string[] = [];
vi.mock('./ChartPane', () => ({
  ChartPane: (props: { paneId: string; symbolId: string; tf: string; canRemove: boolean }) => {
    mounted.push(`${props.symbolId}/${props.tf}`);
    return <div data-testid="pane" data-symbol={props.symbolId} data-tf={props.tf} data-removable={String(props.canRemove)} />;
  },
}));

const sym = (id: string, kind: 'crypto' | 'tradfi' = 'crypto'): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind });
const row = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({ id, price: null, chgPct: null, volUsd: null, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch });
const wl = () => useWatchlistStore.getState();

beforeEach(() => {
  mounted.length = 0;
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

describe('CoinTabPanel', () => {
  const setup = () => {
    const store = createTabsStore({ onChange: () => {} });
    const view = render(<CoinTabPanel store={store} epoch={0} crosshair={createCrosshairHub()} />);
    return { store, view, get: () => store.getState() };
  };
  const tabs = () => screen.getAllByRole('tab');
  const panes = () => screen.getAllByTestId('pane').map((p) => `${p.dataset.symbol}/${p.dataset.tf}`);

  it('shows one tab per coin with its base asset and live price, and the panes of the active tab only', () => {
    const { get } = setup();
    act(() => get().openTab('ETHUSDT_PERP'));
    expect(tabs().map((t) => t.textContent)).toEqual(['BTC73,819.12', 'ETH2,510.50']);
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    expect(panes()).toEqual(['BTCUSDT_PERP/1m', 'BTCUSDT_PERP/5m', 'BTCUSDT_PERP/4h', 'BTCUSDT_PERP/1d']);
  });

  it('follows the live price', () => {
    setup();
    act(() => wl().applyBatch(false, [row('BTCUSDT_PERP', { price: 74000 })]));
    expect(tabs()[0]!.textContent).toBe('BTC74,000.00');
  });

  it('switching tabs mounts the other tab\'s panes and unmounts these', async () => {
    const { get } = setup();
    act(() => get().openTab('ETHUSDT_PERP'));
    await userEvent.click(tabs()[1]!);
    expect(get().activeTab().symbolId).toBe('ETHUSDT_PERP');
    expect(panes()).toEqual(['ETHUSDT_PERP/1m', 'ETHUSDT_PERP/5m', 'ETHUSDT_PERP/4h', 'ETHUSDT_PERP/1d']);
  });

  it('a coin change in the active tab keeps the same pane components (charts are reused)', () => {
    const { get } = setup();
    const before = screen.getAllByTestId('pane');
    act(() => get().loadCoin('SOLUSDT_PERP'));
    const after = screen.getAllByTestId('pane');
    expect(after.map((p) => p.dataset.symbol)).toEqual(['SOLUSDT_PERP', 'SOLUSDT_PERP', 'SOLUSDT_PERP', 'SOLUSDT_PERP']);
    after.forEach((el, i) => expect(el).toBe(before[i]));
  });

  it('opens a tab with +, closes one with its close button, and offers no close on the last tab', async () => {
    const { get } = setup();
    expect(screen.queryByRole('button', { name: 'Close BTC tab' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'New tab' }));
    expect(get().workspace.tabs).toHaveLength(2);
    await userEvent.click(screen.getAllByRole('button', { name: 'Close BTC tab' })[0]!);
    expect(get().workspace.tabs).toHaveLength(1);
  });

  it('adds a pane, and only lets panes be removed while there is more than one', async () => {
    const { get } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Add pane' }));
    expect(panes()).toHaveLength(5);
    expect(screen.getAllByTestId('pane').every((p) => p.dataset.removable === 'true')).toBe(true);
    act(() => {
      for (const pane of get().activeTab().panes.slice(1)) get().removePane(pane.id);
    });
    expect(screen.getAllByTestId('pane').map((p) => p.dataset.removable)).toEqual(['false']);
  });

  it('lays panes out in rows of four', () => {
    expect([1, 4, 5, 8, 9, 12, 13, 16].map(gridRows)).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
  });

  it('shows the symbol name for a coin whose details are not known', () => {
    const { get } = setup();
    act(() => get().loadCoin('GONEUSDT_PERP'));
    expect(tabs()[0]!.textContent).toBe('GONEUSDT–');
  });
});

describe('CoinTabPanel default panes for new tabs', () => {
  it('saves the active tab\'s panes as the default and resets it', async () => {
    const store = createTabsStore({ onChange: () => {} });
    render(<CoinTabPanel store={store} epoch={0} crosshair={createCrosshairHub()} />);
    const menu = () => userEvent.click(screen.getByRole('button', { name: 'Pane options' }));
    await menu();
    expect((screen.getByRole('menuitem', { name: 'Reset default' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Save panes as default for new tabs' }));
    expect(store.getState().file.settings.template!.map((p) => p.tf)).toEqual(['1m', '5m', '4h', '1d']);
    await menu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reset default' }));
    expect(store.getState().file.settings.template).toBeNull();
  });
});
