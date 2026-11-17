import type { DepthReading, Fundamentals } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOverviewGate, useOverviewStore } from './overviewStore';

const reading: DepthReading = { t: 1, bidPct: 59.9, avgBidPct: 58, bandPct: 1 };
const record = (base: string, name = base): Fundamentals => ({
  base,
  id: base.toLowerCase(),
  name,
  category: null,
  website: null,
  marketCap: 1,
  marketCapChgPct: null,
  volume24h: 2,
  circulating: null,
  total: null,
  max: null,
  fdv: null,
  updatedAt: 5,
});
const store = () => useOverviewStore.getState();

afterEach(() => {
  store().reset();
});

describe('overview store', () => {
  it('keeps a depth or spot message for the overview coin and drops one for another coin', () => {
    store().setOverview('AUSDT_PERP');
    store().onMessage({ type: 'depth', symbol: 'BUSDT_PERP', ...reading });
    store().onMessage({ type: 'spot', symbol: 'BUSDT_PERP', price: 3 });
    expect(store().depth).toBeNull();
    expect(store().spot).toBeNull();
    store().onMessage({ type: 'depth', symbol: 'AUSDT_PERP', ...reading });
    store().onMessage({ type: 'spot', symbol: 'AUSDT_PERP', price: null });
    expect(store().depth).toEqual({ symbol: 'AUSDT_PERP', reading, receivedAt: expect.any(Number) });
    expect(store().spot).toEqual({ symbol: 'AUSDT_PERP', price: null });
  });

  it('stamps a depth reading with the browser time it arrived, not the server’s t', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(50_000);
    store().setOverview('AUSDT_PERP');
    store().onMessage({ type: 'depth', symbol: 'AUSDT_PERP', ...reading });
    expect(store().depth!.receivedAt).toBe(50_000);
    vi.useRealTimers();
  });

  it('drops depth and spot when no coin is named', () => {
    store().onMessage({ type: 'depth', symbol: 'AUSDT_PERP', ...reading });
    expect(store().depth).toBeNull();
  });

  it('clears depth and spot when the overview coin changes', () => {
    store().setOverview('AUSDT_PERP');
    store().onMessage({ type: 'depth', symbol: 'AUSDT_PERP', ...reading });
    store().onMessage({ type: 'spot', symbol: 'AUSDT_PERP', price: 2 });
    store().setOverview('AUSDT_PERP');
    expect(store().depth).not.toBeNull();
    store().setOverview('BUSDT_PERP');
    expect(store().overviewId).toBe('BUSDT_PERP');
    expect(store().depth).toBeNull();
    expect(store().spot).toBeNull();
  });

  it('clears depth and spot, but keeps the coin, when the panel closes: the server stops sending them', () => {
    store().setOverview('AUSDT_PERP');
    store().onMessage({ type: 'depth', symbol: 'AUSDT_PERP', ...reading });
    store().onMessage({ type: 'spot', symbol: 'AUSDT_PERP', price: 2 });
    store().clearLive();
    expect(store().overviewId).toBe('AUSDT_PERP');
    expect(store().depth).toBeNull();
    expect(store().spot).toBeNull();
  });

  it('replaces only the record of the message’s base', () => {
    store().setTable([record('BTC'), record('ETH')], 100);
    store().onMessage({ type: 'fundamentals', record: record('ETH', 'Ether') });
    expect(store().fundamentals).toEqual({ BTC: record('BTC'), ETH: record('ETH', 'Ether') });
  });

  it('replaces the whole table, with its time', () => {
    store().setTable([record('BTC')], 100);
    store().setTable([record('SOL')], 200);
    expect(store().fundamentals).toEqual({ SOL: record('SOL') });
    expect(store().fundamentalsAt).toBe(200);
  });

  it('ignores other messages', () => {
    const before = store();
    store().onMessage({ type: 'status', binance: 'up' });
    expect(store()).toEqual(before);
  });
});

describe('overview gate', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const make = () => {
    const applied: string[] = [];
    const gate = createOverviewGate({ setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>) }, (id) => applied.push(id));
    return { gate, applied };
  };

  it('names only the coin that stayed 300 ms', () => {
    const { gate, applied } = make();
    gate.show('A');
    vi.advanceTimersByTime(100);
    gate.show('B');
    vi.advanceTimersByTime(100);
    gate.show('C');
    vi.advanceTimersByTime(299);
    expect(applied).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(applied).toEqual(['C']);
  });

  it('does nothing for the coin already named', () => {
    const { gate, applied } = make();
    gate.show('C');
    vi.advanceTimersByTime(300);
    gate.show('C');
    vi.advanceTimersByTime(1000);
    expect(applied).toEqual(['C']);
  });

  it('going back to the named coin cancels a pending one', () => {
    const { gate, applied } = make();
    gate.show('C');
    vi.advanceTimersByTime(300);
    gate.show('D');
    vi.advanceTimersByTime(100);
    gate.show('C');
    vi.advanceTimersByTime(1000);
    expect(applied).toEqual(['C']);
  });

  it('dispose cancels a pending call', () => {
    const { gate, applied } = make();
    gate.show('A');
    gate.dispose();
    vi.advanceTimersByTime(1000);
    expect(applied).toEqual([]);
  });
});
