import type { SymbolInfo, WatchRow } from '@scalphelper/shared';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWatchlistStore } from '../stores/watchlistStore';
import { Watchlist } from './Watchlist';

// jsdom has no layout, so give the scroll container a size or the virtual list renders no rows.
const proto = Element.prototype;
const original = {
  height: Object.getOwnPropertyDescriptor(proto, 'clientHeight'),
  width: Object.getOwnPropertyDescriptor(proto, 'clientWidth'),
};
beforeAll(() => {
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get: () => 600 });
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get: () => 500 });
});
afterAll(() => {
  if (original.height) Object.defineProperty(proto, 'clientHeight', original.height);
  if (original.width) Object.defineProperty(proto, 'clientWidth', original.width);
});

const NOW = 1_794_440_000_000;
const sym = (id: string, priceDecimals: number, fundingIntervalHours = 8): SymbolInfo => ({
  id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals, qtyDecimals: 0, fundingIntervalHours, kind: 'crypto',
});
const row = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({
  id, price: null, chgPct: null, volUsd: null, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch,
});

beforeEach(() => {
  const store = useWatchlistStore.getState();
  store.reset();
  store.setSymbols([sym('BTCUSDT_PERP', 1), sym('WLDUSDT_PERP', 4, 4), sym('NEWUSDT_PERP', 3)]);
  store.applyBatch(true, [
    row('BTCUSDT_PERP', { price: 73819.1, chgPct: -0.12, volUsd: 12.1e9, fundingRate: 0.01, nextFundingTime: NOW + ((5 * 60 + 46) * 60 + 26) * 1000, oiUsd: 8.17e9, oiChgPct: 0.35 }),
    row('WLDUSDT_PERP', { price: 0.5602, chgPct: 7.07, volUsd: 524.16e6, fundingRate: -0.0611, nextFundingTime: NOW + 60_000, oiUsd: 79e6, oiChgPct: -2.5 }),
    row('NEWUSDT_PERP'),
  ]);
});
afterEach(cleanup);

const renderList = (onSelect = vi.fn(), selectedId = 'BTCUSDT_PERP') => {
  render(<Watchlist selectedId={selectedId} onSelect={onSelect} now={() => NOW} />);
  return onSelect;
};
const rowOf = (name: string) => screen.getByRole('row', { name: new RegExp(name) });
const order = () => screen.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell')[0]!.textContent);

describe('Watchlist', () => {
  it('shows the number of symbols', () => {
    renderList();
    expect(screen.getByText('3')).toBeTruthy();
  });

  it('formats each value, using the price decimals of the symbol', () => {
    renderList();
    const btc = within(rowOf('BTCUSDT')).getAllByRole('cell').map((c) => c.textContent);
    expect(btc[1]).toBe('73,819.1');
    expect(btc[2]).toBe('-0.12%');
    expect(btc[3]).toBe('12.1B');
    expect(btc[4]).toContain('+0.0100%');
    expect(btc[4]).toContain('8h');
    expect(btc[4]).toContain('05:46:26');
    expect(btc[5]).toBe('8.17B');
    expect(btc[6]).toBe('+0.35%');
    const wld = within(rowOf('WLDUSDT')).getAllByRole('cell').map((c) => c.textContent);
    expect(wld[1]).toBe('0.5602');
    expect(wld[4]).toContain('4h');
  });

  it('shows a dash for values that have not arrived', () => {
    renderList();
    const cells = within(rowOf('NEWUSDT')).getAllByRole('cell').map((c) => c.textContent);
    expect(cells.slice(1)).toEqual(['–', '–', '–', '–', '–', '–']);
  });

  it('colours gains and losses', () => {
    renderList();
    expect(within(rowOf('BTCUSDT')).getAllByRole('cell')[2]!.className).toContain('down');
    expect(within(rowOf('WLDUSDT')).getAllByRole('cell')[2]!.className).toContain('up');
  });

  it('sorts by USD volume first, and by another column when its header is clicked', async () => {
    renderList();
    expect(order()).toEqual(['BTCUSDT', 'WLDUSDT', 'NEWUSDT']);
    await userEvent.click(screen.getByRole('columnheader', { name: /24h %/ }));
    expect(order()).toEqual(['WLDUSDT', 'BTCUSDT', 'NEWUSDT']);
    await userEvent.click(screen.getByRole('columnheader', { name: /24h %/ }));
    expect(order()).toEqual(['BTCUSDT', 'WLDUSDT', 'NEWUSDT']);
  });

  it('marks the sorted column for assistive technology', async () => {
    renderList();
    expect(screen.getByRole('columnheader', { name: /Vol/ }).getAttribute('aria-sort')).toBe('descending');
    await userEvent.click(screen.getByRole('columnheader', { name: /Symbol/ }));
    expect(screen.getByRole('columnheader', { name: /Symbol/ }).getAttribute('aria-sort')).toBe('ascending');
    expect(screen.getByRole('columnheader', { name: /Vol/ }).getAttribute('aria-sort')).toBe('none');
  });

  it('filters as you type', async () => {
    renderList();
    await userEvent.type(screen.getByRole('searchbox'), 'wld');
    expect(order()).toEqual(['WLDUSDT']);
  });

  it('says so when nothing matches', async () => {
    renderList();
    await userEvent.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText(/No symbols match/)).toBeTruthy();
  });

  it('calls onSelect with the symbol id when a row is clicked', async () => {
    const onSelect = renderList();
    await userEvent.click(rowOf('WLDUSDT'));
    expect(onSelect).toHaveBeenCalledWith('WLDUSDT_PERP');
  });

  it('marks the selected row', () => {
    renderList(vi.fn(), 'WLDUSDT_PERP');
    expect(rowOf('WLDUSDT').getAttribute('aria-selected')).toBe('true');
    expect(rowOf('BTCUSDT').getAttribute('aria-selected')).toBe('false');
  });
});
