import type { SymbolInfo } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { MarketStore } from './store';

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const make = () => {
  const store = new MarketStore();
  store.setSymbols([sym('BTCUSDT_PERP'), sym('ETHUSDT_PERP')]);
  store.takeDirty();
  return store;
};
const row = (store: MarketStore, id: string) => store.snapshot().find((r) => r.id === id)!;

describe('MarketStore', () => {
  it('starts every symbol with empty values', () => {
    expect(row(make(), 'BTCUSDT_PERP')).toEqual({
      id: 'BTCUSDT_PERP', price: null, chgPct: null, volUsd: null, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null,
    });
  });

  it('applies ticker and mark updates', () => {
    const store = make();
    store.applyTicker('BTCUSDT_PERP', { price: 73819.1, chgPct: -0.12, volUsd: 12.1e9 });
    store.applyMark('BTCUSDT_PERP', { markPrice: 73820, fundingRate: 0.01, nextFundingTime: 123 });
    expect(row(store, 'BTCUSDT_PERP')).toMatchObject({ price: 73819.1, chgPct: -0.12, volUsd: 12.1e9, fundingRate: 0.01, nextFundingTime: 123 });
  });

  it('ignores symbols it does not know', () => {
    const store = make();
    store.applyTicker('NOTLISTEDUSDT_PERP', { price: 1, chgPct: 1, volUsd: 1 });
    store.applyMark('BTCUSDC_PERP', { markPrice: 1, fundingRate: 1, nextFundingTime: 1 });
    store.applyOi('BTCUSDT_261225_PERP', 5);
    store.applyOiChg('NOPE', 3);
    expect(store.snapshot()).toHaveLength(2);
    expect(store.takeDirty()).toEqual([]);
  });

  it('computes OI in USD from coins and mark price once both are known', () => {
    const store = make();
    store.applyOi('BTCUSDT_PERP', 80_000);
    expect(row(store, 'BTCUSDT_PERP').oiUsd).toBeNull();
    expect(store.oiCoins('BTCUSDT_PERP')).toBe(80_000);
    store.applyMark('BTCUSDT_PERP', { markPrice: 70_000, fundingRate: 0.01, nextFundingTime: 1 });
    expect(row(store, 'BTCUSDT_PERP').oiUsd).toBe(5.6e9);
    store.applyMark('BTCUSDT_PERP', { markPrice: 75_000, fundingRate: 0.01, nextFundingTime: 1 });
    expect(row(store, 'BTCUSDT_PERP').oiUsd).toBe(6e9);
  });

  it('reports each changed row once', () => {
    const store = make();
    store.applyTicker('BTCUSDT_PERP', { price: 1, chgPct: 2, volUsd: 3 });
    store.applyOiChg('BTCUSDT_PERP', 1.5);
    expect(store.takeDirty().map((r) => r.id)).toEqual(['BTCUSDT_PERP']);
    expect(store.takeDirty()).toEqual([]);
  });

  it('does not report a row when the same values are applied again', () => {
    const store = make();
    store.applyTicker('ETHUSDT_PERP', { price: 1, chgPct: 2, volUsd: 3 });
    store.takeDirty();
    store.applyTicker('ETHUSDT_PERP', { price: 1, chgPct: 2, volUsd: 3 });
    expect(store.takeDirty()).toEqual([]);
  });

  it('adds new symbols, removes delisted ones and keeps existing values', () => {
    const store = make();
    store.applyTicker('BTCUSDT_PERP', { price: 9, chgPct: 0, volUsd: 0 });
    store.takeDirty();
    store.setSymbols([sym('BTCUSDT_PERP'), sym('SOLUSDT_PERP')]);
    expect(store.snapshot().map((r) => r.id).sort()).toEqual(['BTCUSDT_PERP', 'SOLUSDT_PERP']);
    expect(row(store, 'BTCUSDT_PERP').price).toBe(9);
    expect(store.takeDirty().map((r) => r.id)).toEqual(['SOLUSDT_PERP']);
    expect(store.takeRemoved()).toEqual(['ETHUSDT_PERP']);
  });
});

describe('MarketStore.funding', () => {
  it('is null before any mark frame, then the rate with the time it arrived', () => {
    let now = 1_000;
    const store = new MarketStore({ now: () => now });
    store.setSymbols([sym('BTCUSDT_PERP')]);
    expect(store.funding('BTCUSDT_PERP')).toBeNull();
    now = 5_000;
    store.applyMark('BTCUSDT_PERP', { markPrice: 1, fundingRate: -0.012, nextFundingTime: 9 });
    expect(store.funding('BTCUSDT_PERP')).toEqual({ rate: -0.012, at: 5_000 });
    now = 9_000;
    store.applyMark('BTCUSDT_PERP', { markPrice: 1, fundingRate: -0.012, nextFundingTime: 9 });
    expect(store.funding('BTCUSDT_PERP')).toEqual({ rate: -0.012, at: 9_000 });
    expect(store.funding('NOPEUSDT_PERP')).toBeNull();
  });
});

describe('MarketStore.price', () => {
  it('is the last traded price, or null', () => {
    const store = make();
    expect(store.price('BTCUSDT_PERP')).toBeNull();
    store.applyTicker('BTCUSDT_PERP', { price: 70_000, chgPct: 0, volUsd: 1 });
    expect(store.price('BTCUSDT_PERP')).toBe(70_000);
    expect(store.price('NOPEUSDT_PERP')).toBeNull();
  });
});
