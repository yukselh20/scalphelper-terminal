import type { Fundamentals, RatioPoint, SymbolInfo, WatchRow } from '@scalphelper/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChecklistFeed } from '../lib/checklistData';
import { useOverviewStore } from '../stores/overviewStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { OverviewCard } from './OverviewCard';

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);
const A = 'HUMAUSDT_PERP';
const B = 'BTCUSDT_PERP';
const PEPE = '1000PEPEUSDT_PERP';
const GOLD = 'XAUUSDT_PERP';
const symbol = (id: string, base: string, patch: Partial<SymbolInfo> = {}): SymbolInfo => ({
  id,
  exchange: 'binance',
  base,
  quote: 'USDT',
  priceDecimals: 6,
  qtyDecimals: 0,
  fundingIntervalHours: 8,
  kind: 'crypto',
  ...patch,
});
const watch = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({
  id,
  price: 1,
  chgPct: 0,
  volUsd: 1e6,
  fundingRate: 0.01,
  nextFundingTime: null,
  oiUsd: null,
  oiChgPct: null,
  ...patch,
});
const record = (base: string, patch: Partial<Fundamentals> = {}): Fundamentals => ({
  base,
  id: base.toLowerCase(),
  name: 'Huma Finance',
  category: 'DeFi',
  website: 'https://www.huma.finance/',
  marketCap: 30.68e6,
  marketCapChgPct: 33.5,
  volume24h: 17.98e6,
  circulating: 3.54e9,
  total: 10e9,
  max: 10e9,
  fdv: 86.57e6,
  updatedAt: NOW - 12 * 60_000,
  ...patch,
});
const point = (long: number, t = NOW - 5 * 60_000): RatioPoint => ({ t, long, short: 1 - long });
const feed = (symbolId: string | null, ratios: ChecklistFeed['ratios'] = {}): ChecklistFeed => ({ symbolId, stale: false, candles: {}, oi: {}, reasons: {}, ratios, fundingHist: null });
const fullRatios = (): ChecklistFeed['ratios'] => ({
  'longShort:5m': [point(0.558)],
  'topTraders:5m': [point(0.509)],
  'exposure:5m': Array.from({ length: 12 }, (_, i) => ({ t: NOW - (12 - i) * 300_000, long: 46.5, short: 53.5 })),
});
const bar = (label: string) => screen.getByRole('group', { name: label });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(NOW);
  useWatchlistStore.getState().setSymbols([symbol(A, 'HUMA', { fundingIntervalHours: 1 }), symbol(B, 'BTC', { priceDecimals: 1 }), symbol(PEPE, '1000PEPE', { priceDecimals: 7 }), symbol(GOLD, 'XAU', { kind: 'tradfi', priceDecimals: 2 })]);
  useWatchlistStore
    .getState()
    .applyBatch(true, [
      watch(A, { price: 0.008657, fundingRate: -0.1043, nextFundingTime: NOW + (34 * 60 + 7) * 1000, oiUsd: 60.8e6, oiChgPct: -1.2 }),
      watch(B, { price: 65266.9, fundingRate: 0.005, oiUsd: 8.1e9, oiChgPct: 0.4 }),
      watch(PEPE, { price: 0.0039 }),
      watch(GOLD, { price: 4000 }),
    ]);
  useOverviewStore.getState().setTable([record('HUMA')], NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useWatchlistStore.getState().reset();
  useOverviewStore.getState().reset();
});

describe('OverviewCard', () => {
  it('shows the header from the watchlist: price, funding with its interval and countdown, OI with its arrow', () => {
    render(<OverviewCard activeId={A} feed={feed(null)} exposurePoints={12} />);
    const text = document.body.textContent!;
    expect(text).toContain('HUMAUSDT');
    expect(text).toContain('Huma Finance · DeFi');
    expect(text).toContain('0.008657');
    expect(text).toContain('Funding (1h)');
    expect(text).toContain('−0.104 %');
    expect(text).toContain('in 00:34:07');
    expect(text).toContain('$60.80M');
    expect(text).toContain('▼ −1.2 % / 15m');
  });

  it('shows the new coin’s header at once on a switch, without any request', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { rerender } = render(<OverviewCard activeId={A} feed={feed(null)} exposurePoints={12} />);
    rerender(<OverviewCard activeId={B} feed={feed(A, fullRatios())} exposurePoints={12} />);
    const text = document.body.textContent!;
    expect(text).toContain('BTCUSDT');
    expect(text).toContain('65,266.9');
    expect(text).toContain('▲ +0.4 % / 15m');
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('never shows the previous coin’s bars or spot under the new coin', () => {
    act(() => {
      useOverviewStore.getState().setOverview(A);
      useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: NOW, bidPct: 59.9, avgBidPct: 58, bandPct: 0.21 });
      useOverviewStore.getState().onMessage({ type: 'spot', symbol: A, price: 0.00908 });
    });
    // The panel already names B; the feed and the pushes still belong to A.
    render(<OverviewCard activeId={B} feed={feed(A, fullRatios())} exposurePoints={12} />);
    for (const label of ['Order book', 'Long/short', 'Top traders', 'Exposure']) {
      expect(within(bar(label)).queryByText(/\d %/)).toBeNull();
      expect(bar(label).querySelector('.ratio-bar-fill')).toBeNull();
    }
    expect(document.body.textContent).toContain('…');
    expect(document.body.textContent).not.toContain('0.00908');
  });

  it('fills the bars with the coin’s own data', () => {
    act(() => {
      useOverviewStore.getState().setOverview(A);
      useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: NOW, bidPct: 59.9, avgBidPct: 58, bandPct: 0.21 });
      useOverviewStore.getState().onMessage({ type: 'spot', symbol: A, price: 0.00908 });
    });
    render(<OverviewCard activeId={A} feed={feed(A, fullRatios())} exposurePoints={12} />);
    expect(bar('Order book').textContent).toContain('B 59.9 %');
    expect(bar('Order book').textContent).toContain('40.1 % A');
    expect(bar('Order book').textContent).toContain('±0.21 %');
    expect(bar('Long/short').textContent).toContain('L 55.8 %');
    expect(bar('Top traders').textContent).toContain('49.1 % S');
    expect(bar('Exposure').textContent).toContain('L 46.5 %');
    expect(bar('Exposure').textContent).toContain('1h');
    expect(document.body.textContent).toContain('Spot 0.009080');
  });

  it('empties the order book bar and says stale when no reading has arrived for over 3 s', () => {
    act(() => {
      useOverviewStore.getState().setOverview(A);
      useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: NOW, bidPct: 59.9, avgBidPct: 58, bandPct: 0.21 });
    });
    render(<OverviewCard activeId={A} feed={feed(A)} exposurePoints={12} />);
    act(() => vi.advanceTimersByTime(3000));
    expect(bar('Order book').textContent).toContain('B 59.9 %');
    act(() => vi.advanceTimersByTime(1000));
    expect(bar('Order book').querySelector('.ratio-bar-fill')).toBeNull();
    expect(within(bar('Order book')).queryByText(/\d %/)).toBeNull();
    expect(bar('Order book').textContent).toContain('stale');
    // A new reading brings it back.
    act(() => useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: NOW, bidPct: 52, avgBidPct: 58, bandPct: 0.21 }));
    expect(bar('Order book').textContent).toContain('B 52.0 %');
  });

  it('sums the exposure over the points asked for', () => {
    const ratios = { ...fullRatios(), 'exposure:5m': [...Array.from({ length: 9 }, () => ({ t: NOW - 600_000, long: 90, short: 10 })), ...Array.from({ length: 3 }, () => ({ t: NOW - 300_000, long: 30, short: 70 }))] };
    render(<OverviewCard activeId={A} feed={feed(A, ratios)} exposurePoints={3} />);
    expect(bar('Exposure').textContent).toContain('L 30.0 %');
    expect(bar('Exposure').textContent).toContain('15 min');
  });

  it('dims a bar whose newest point is older than 15 minutes', () => {
    render(<OverviewCard activeId={A} feed={feed(A, { ...fullRatios(), 'longShort:5m': [point(0.558, NOW - 20 * 60_000)] })} exposurePoints={12} />);
    expect(bar('Long/short').className).toContain('dim');
    expect(bar('Top traders').className).not.toContain('dim');
  });

  it('shows the fundamentals, with – for a missing figure and the age of the data', () => {
    act(() => useOverviewStore.getState().setTable([record('HUMA', { max: null })], NOW));
    render(<OverviewCard activeId={A} feed={feed(null)} exposurePoints={12} />);
    const text = document.body.textContent!;
    expect(text).toContain('Market cap$30.68M ▲ 33.5 %');
    expect(text).toContain('Vol / mcap58.6 %');
    expect(text).toContain('Max supply–');
    expect(text).toContain('Circulating3.54B HUMA');
    expect(text).toContain('CoinGecko · 12 min ago');
    const link = screen.getByRole('link', { name: /huma\.finance/ });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('renders no link for a website that is not http or https', () => {
    act(() => useOverviewStore.getState().setTable([record('HUMA', { website: 'javascript:alert(1)' })], NOW));
    render(<OverviewCard activeId={A} feed={feed(null)} exposurePoints={12} />);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('says so when CoinGecko has no record, and shows no block for a TradFi coin', () => {
    const { rerender } = render(<OverviewCard activeId={B} feed={feed(null)} exposurePoints={12} />);
    expect(document.body.textContent).toContain('no CoinGecko data');
    rerender(<OverviewCard activeId={GOLD} feed={feed(null)} exposurePoints={12} />);
    expect(document.body.textContent).not.toContain('CoinGecko');
    expect(document.body.textContent).not.toContain('Market cap');
  });

  it('labels the spot price of a 1000-prefixed contract', () => {
    act(() => {
      useOverviewStore.getState().setOverview(PEPE);
      useOverviewStore.getState().onMessage({ type: 'spot', symbol: PEPE, price: 0.00391 });
    });
    render(<OverviewCard activeId={PEPE} feed={feed(null)} exposurePoints={12} />);
    expect(document.body.textContent).toContain('Spot ×1000 0.0039100');
  });

  it('says no spot market when there is none', () => {
    act(() => {
      useOverviewStore.getState().setOverview(A);
      useOverviewStore.getState().onMessage({ type: 'spot', symbol: A, price: null });
    });
    render(<OverviewCard activeId={A} feed={feed(null)} exposurePoints={12} />);
    expect(document.body.textContent).toContain('no spot market');
  });

  it('never says buy or sell', () => {
    act(() => {
      useOverviewStore.getState().setOverview(A);
      useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: NOW, bidPct: 59.9, avgBidPct: 58, bandPct: 1 });
    });
    render(<OverviewCard activeId={A} feed={feed(A, fullRatios())} exposurePoints={12} />);
    expect(document.body.textContent).not.toMatch(/buy|sell/i);
    for (const el of document.querySelectorAll('[title]')) expect(el.getAttribute('title')).not.toMatch(/buy|sell/i);
  });
});
