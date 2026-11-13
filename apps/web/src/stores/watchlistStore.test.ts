import type { SymbolInfo, WatchRow } from '@scalphelper/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { selectVisibleRows, unknownSymbolIds, useWatchlistStore } from './watchlistStore';

const row = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({
  id, price: null, chgPct: null, volUsd: null, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch,
});
const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const store = () => useWatchlistStore.getState();
const visible = () => selectVisibleRows(store()).map((r) => r.id);

beforeEach(() => useWatchlistStore.getState().reset());

describe('watchlistStore', () => {
  it('replaces everything on a snapshot', () => {
    store().applyBatch(true, [row('A'), row('B')]);
    store().applyBatch(true, [row('C')]);
    expect(Object.keys(store().rows)).toEqual(['C']);
  });

  it('merges changed rows and keeps the others', () => {
    store().applyBatch(true, [row('A', { price: 1 }), row('B', { price: 2 })]);
    store().applyBatch(false, [row('B', { price: 3 }), row('C', { price: 4 })]);
    expect(store().rows.A!.price).toBe(1);
    expect(store().rows.B!.price).toBe(3);
    expect(store().rows.C!.price).toBe(4);
  });

  it('notifies subscribers once per batch', () => {
    store().applyBatch(true, [row('A'), row('B'), row('C')]);
    let notifications = 0;
    const unsubscribe = useWatchlistStore.subscribe(() => notifications++);
    store().applyBatch(false, [row('A', { price: 1 }), row('B', { price: 2 }), row('C', { price: 3 })]);
    unsubscribe();
    expect(notifications).toBe(1);
  });

  it('sorts by USD volume, largest first, by default', () => {
    store().applyBatch(true, [row('A', { volUsd: 1 }), row('B', { volUsd: 9 }), row('C')]);
    expect(store().sort).toEqual({ key: 'volUsd', dir: 'desc' });
    expect(visible()).toEqual(['B', 'A', 'C']);
  });

  it('flips direction when the active column is chosen again', () => {
    store().setSort('volUsd');
    expect(store().sort).toEqual({ key: 'volUsd', dir: 'asc' });
    store().setSort('volUsd');
    expect(store().sort).toEqual({ key: 'volUsd', dir: 'desc' });
  });

  it('starts a new numeric column descending and the symbol column ascending', () => {
    store().setSort('oiChgPct');
    expect(store().sort).toEqual({ key: 'oiChgPct', dir: 'desc' });
    store().setSort('symbol');
    expect(store().sort).toEqual({ key: 'symbol', dir: 'asc' });
  });

  it('filters by search text, ignoring case and surrounding spaces', () => {
    store().applyBatch(true, [row('BTCUSDT_PERP'), row('ETHUSDT_PERP'), row('1000PEPEUSDT_PERP')]);
    store().setSort('symbol');
    store().setSearch('  pepe ');
    expect(visible()).toEqual(['1000PEPEUSDT_PERP']);
    store().setSearch('usdt');
    expect(visible()).toHaveLength(3);
    store().setSearch('');
    expect(visible()).toHaveLength(3);
  });

  it('stores symbol details by id', () => {
    store().setSymbols([sym('BTCUSDT_PERP')]);
    expect(store().symbols.BTCUSDT_PERP!.priceDecimals).toBe(2);
  });

  it('does not match the internal _PERP suffix when searching', () => {
    store().applyBatch(true, [row('BTCUSDT_PERP'), row('PERPUSDT_PERP')]);
    store().setSearch('perp');
    expect(visible()).toEqual(['PERPUSDT_PERP']);
    store().setSearch('_');
    expect(visible()).toEqual([]);
  });

  it('reports rows whose symbol details are missing, such as a new listing', () => {
    store().setSymbols([sym('BTCUSDT_PERP')]);
    expect(unknownSymbolIds(store(), [row('BTCUSDT_PERP'), row('NEWUSDT_PERP')])).toEqual(['NEWUSDT_PERP']);
    expect(unknownSymbolIds(store(), [row('BTCUSDT_PERP')])).toEqual([]);
  });
});
