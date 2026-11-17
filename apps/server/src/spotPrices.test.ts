import type { SymbolInfo } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPOT_POLL_MS, SpotPrices } from './spotPrices';
import { fixture } from './testFixtures';

const sym = (base: string, kind: SymbolInfo['kind'] = 'crypto'): SymbolInfo => ({
  id: `${base}USDT_PERP`,
  exchange: 'binance',
  base,
  quote: 'USDT',
  priceDecimals: 2,
  qtyDecimals: 0,
  fundingIntervalHours: 8,
  kind,
});

const tickers = fixture<{ symbol: string; price: string }[]>('spot.tickerPrice.json');
const spotOf = (symbol: string) => Number(tickers.find((t) => t.symbol === symbol)!.price);

function setup() {
  const state = {
    calls: [] as string[],
    answer: (): Response => new Response(JSON.stringify(tickers), { status: 200 }),
    futures: new Map<string, number | null>([
      ['BTCUSDT_PERP', spotOf('BTCUSDT') * 1.001],
      ['1000PEPEUSDT_PERP', spotOf('PEPEUSDT') * 1000 * 0.999],
      ['NOSPOTUSDT_PERP', 5],
      ['XAUUSDT_PERP', 4000],
      ['WLDUSDT_PERP', spotOf('WLDUSDT') * 1.2],
    ]),
    logs: [] as string[],
  };
  const spot = new SpotPrices({
    fetch: (async (url: string) => {
      state.calls.push(String(url));
      return state.answer();
    }) as unknown as typeof fetch,
    baseUrl: 'https://spot.test',
    symbols: { all: () => [sym('BTC'), sym('1000PEPE'), sym('NOSPOT'), sym('XAU', 'tradfi'), sym('WLD')] },
    futuresPrice: (id) => state.futures.get(id) ?? null,
    log: (m) => state.logs.push(m),
  });
  const prices: [string, number | null][] = [];
  spot.onPrice((id, price) => prices.push([id, price]));
  return { spot, state, prices };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('SpotPrices', () => {
  it('polls the all-symbols price list and reports BTC as it is', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    expect(state.calls).toEqual(['https://spot.test/api/v3/ticker/price']);
    expect(prices).toEqual([['BTCUSDT_PERP', spotOf('BTCUSDT')]]);
    spot.stop();
  });

  it('reports a 1000-prefixed contract in its own units', async () => {
    const { spot, prices } = setup();
    spot.setCoins(['1000PEPEUSDT_PERP']);
    await flush();
    expect(prices).toHaveLength(1);
    expect(prices[0]![1]).toBeCloseTo(spotOf('PEPEUSDT') * 1000, 12);
    spot.stop();
  });

  it('reports null for a coin without a spot market', async () => {
    const { spot, prices } = setup();
    spot.setCoins(['NOSPOTUSDT_PERP']);
    await flush();
    expect(prices).toEqual([['NOSPOTUSDT_PERP', null]]);
    spot.stop();
  });

  it('reports null for a TradFi coin without looking it up', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['XAUUSDT_PERP']);
    await flush();
    expect(prices).toEqual([['XAUUSDT_PERP', null]]);
    // No spot list is needed for TradFi only.
    expect(state.calls).toEqual([]);
    spot.stop();
  });

  it('reports null when spot is more than 15 % from the futures price, or the futures price is unknown', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['WLDUSDT_PERP']);
    await flush();
    expect(prices).toEqual([['WLDUSDT_PERP', null]]);
    state.futures.set('WLDUSDT_PERP', null);
    state.futures.set('BTCUSDT_PERP', null);
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    expect(prices.at(-1)).toEqual(['BTCUSDT_PERP', null]);
    spot.stop();
  });

  it('reports a price once, then only when it changes', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS * 3);
    expect(state.calls).toHaveLength(4);
    expect(prices).toHaveLength(1);
    state.answer = () => new Response(JSON.stringify([{ symbol: 'BTCUSDT', price: String(spotOf('BTCUSDT') + 10) }]), { status: 200 });
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS);
    expect(prices).toHaveLength(2);
    expect(prices[1]![1]).toBeCloseTo(spotOf('BTCUSDT') + 10, 6);
    spot.stop();
  });

  it('reports a newly added coin at once from the last answer', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    spot.setCoins(['BTCUSDT_PERP', '1000PEPEUSDT_PERP']);
    expect(prices.map(([id]) => id)).toEqual(['BTCUSDT_PERP', '1000PEPEUSDT_PERP']);
    expect(state.calls).toHaveLength(1);
    spot.stop();
  });

  it('does not answer a coin from the price list of a poll that had stopped', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    spot.setCoins([]);
    state.answer = () => new Response(JSON.stringify([{ symbol: 'BTCUSDT', price: String(spotOf('BTCUSDT') + 10) }]), { status: 200 });
    spot.setCoins(['BTCUSDT_PERP']);
    expect(prices).toHaveLength(1);
    await flush();
    expect(prices).toHaveLength(2);
    expect(prices[1]![1]).toBeCloseTo(spotOf('BTCUSDT') + 10, 6);
    spot.stop();
  });

  it('tells the last value it reported for a coin, and nothing for a coin not reported', async () => {
    const { spot } = setup();
    spot.setCoins(['BTCUSDT_PERP', 'NOSPOTUSDT_PERP']);
    expect(spot.current('BTCUSDT_PERP')).toBeUndefined();
    await flush();
    expect(spot.current('BTCUSDT_PERP')).toBe(spotOf('BTCUSDT'));
    expect(spot.current('NOSPOTUSDT_PERP')).toBeNull();
    spot.setCoins(['NOSPOTUSDT_PERP']);
    expect(spot.current('BTCUSDT_PERP')).toBeUndefined();
    spot.stop();
  });

  it('polls only while a coin is wanted', async () => {
    const { spot, state } = setup();
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS * 3);
    expect(state.calls).toHaveLength(0);
    spot.setCoins(['BTCUSDT_PERP']);
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS);
    expect(state.calls).toHaveLength(2);
    spot.setCoins([]);
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS * 3);
    expect(state.calls).toHaveLength(2);
  });

  it('pauses for Retry-After after a 429', async () => {
    const { spot, state } = setup();
    state.answer = () => new Response('{}', { status: 429, headers: { 'Retry-After': '30' } });
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    expect(state.calls).toHaveLength(1);
    state.answer = () => new Response(JSON.stringify(tickers), { status: 200 });
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS * 6);
    expect(state.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS);
    expect(state.calls).toHaveLength(2);
    spot.stop();
  });

  it('pauses 60 s after a 418 without Retry-After', async () => {
    const { spot, state } = setup();
    state.answer = () => new Response('{}', { status: 418 });
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS);
    expect(state.calls).toHaveLength(2);
    spot.stop();
  });

  it('keeps the last value through a failed call and logs it once', async () => {
    const { spot, state, prices } = setup();
    spot.setCoins(['BTCUSDT_PERP']);
    await flush();
    state.answer = () => {
      throw new TypeError('fetch failed');
    };
    await vi.advanceTimersByTimeAsync(SPOT_POLL_MS * 3);
    expect(prices).toEqual([['BTCUSDT_PERP', spotOf('BTCUSDT')]]);
    expect(state.logs).toHaveLength(1);
    expect(state.logs[0]).toContain('fetch failed');
    spot.stop();
  });
});
