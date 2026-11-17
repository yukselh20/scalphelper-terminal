import type { SymbolInfo } from '@scalphelper/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FUNDING_SAMPLES, FundingSampler } from './fundingSampler';

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const MIN = 60_000;
/** 2026-11-17 12:00:30 UTC. */
const T0 = Date.UTC(2026, 10, 17, 12, 0, 30);

function setup() {
  const state = {
    now: T0,
    list: [sym('AUSDT_PERP'), sym('BUSDT_PERP')],
    rates: new Map<string, { rate: number; at: number }>(),
  };
  const sampler = new FundingSampler({
    store: { funding: (id) => state.rates.get(id) ?? null },
    symbols: { all: () => state.list },
    now: () => state.now,
  });
  /** A fresh mark frame for `id` at the current time. */
  const mark = (id: string, rate: number) => state.rates.set(id, { rate, at: state.now });
  return { sampler, state, mark };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('FundingSampler', () => {
  it('takes one sample per symbol, timed at the start of the minute', () => {
    const { sampler, mark } = setup();
    mark('AUSDT_PERP', 0.01);
    mark('BUSDT_PERP', -0.02);
    sampler.sample();
    expect(sampler.samples('AUSDT_PERP')).toEqual([{ t: Date.UTC(2026, 10, 17, 12), rate: 0.01 }]);
    expect(sampler.samples('BUSDT_PERP')).toEqual([{ t: Date.UTC(2026, 10, 17, 12), rate: -0.02 }]);
  });

  it('tells listeners after each sample', () => {
    const { sampler } = setup();
    let calls = 0;
    sampler.onSample(() => calls++);
    sampler.sample();
    sampler.sample();
    expect(calls).toBe(2);
  });

  it('keeps one sample when called twice in the same minute', () => {
    const { sampler, state, mark } = setup();
    mark('AUSDT_PERP', 0.01);
    sampler.sample();
    state.now += 20_000;
    mark('AUSDT_PERP', 0.02);
    sampler.sample();
    expect(sampler.samples('AUSDT_PERP')).toHaveLength(1);
  });

  it(`keeps the newest ${FUNDING_SAMPLES} samples`, () => {
    const { sampler, state, mark } = setup();
    for (let i = 0; i < 121; i++) {
      mark('AUSDT_PERP', i);
      sampler.sample();
      state.now += MIN;
    }
    const kept = sampler.samples('AUSDT_PERP');
    expect(kept).toHaveLength(120);
    expect(kept[0]!.rate).toBe(1);
    expect(kept.at(-1)!.rate).toBe(120);
  });

  it('takes no sample for a symbol without a rate', () => {
    const { sampler, mark } = setup();
    mark('AUSDT_PERP', 0.01);
    sampler.sample();
    expect(sampler.samples('BUSDT_PERP')).toEqual([]);
  });

  it('takes no sample from a rate older than 90 s (stream down)', () => {
    const { sampler, state } = setup();
    state.rates.set('AUSDT_PERP', { rate: 0.01, at: state.now - 91_000 });
    state.rates.set('BUSDT_PERP', { rate: 0.02, at: state.now - 89_000 });
    sampler.sample();
    expect(sampler.samples('AUSDT_PERP')).toEqual([]);
    expect(sampler.samples('BUSDT_PERP')).toHaveLength(1);
  });

  it('drops the ring of a symbol that is no longer listed', () => {
    const { sampler, state, mark } = setup();
    mark('AUSDT_PERP', 0.01);
    sampler.sample();
    state.list = [sym('BUSDT_PERP')];
    state.now += MIN;
    sampler.sample();
    expect(sampler.samples('AUSDT_PERP')).toEqual([]);
  });

  it('hands out a copy', () => {
    const { sampler, mark } = setup();
    mark('AUSDT_PERP', 0.01);
    sampler.sample();
    sampler.samples('AUSDT_PERP').push({ t: 0, rate: 9 });
    expect(sampler.samples('AUSDT_PERP')).toHaveLength(1);
  });

  it('starts at the next full minute, then samples every 60 s until stopped', () => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    const store = { funding: () => ({ rate: 0.01, at: Date.now() }) };
    const sampler = new FundingSampler({ store, symbols: { all: () => [sym('AUSDT_PERP')] } });
    sampler.start();
    vi.advanceTimersByTime(29_000);
    expect(sampler.samples('AUSDT_PERP')).toHaveLength(0);
    vi.advanceTimersByTime(1_000);
    expect(sampler.samples('AUSDT_PERP')).toHaveLength(1);
    vi.advanceTimersByTime(2 * MIN);
    expect(sampler.samples('AUSDT_PERP')).toHaveLength(3);
    sampler.stop();
    vi.advanceTimersByTime(5 * MIN);
    expect(sampler.samples('AUSDT_PERP')).toHaveLength(3);
  });
});
