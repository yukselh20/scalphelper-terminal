import { defaultWorkspaceFile, emaOf, needKey, type Candle, type ChecklistRow, type Need, type SymbolInfo, type WatchRow } from '@scalphelper/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bullishCloses, fromCloses } from '../../../../packages/shared/src/indicators/testSeries';
import type { ChecklistFeed, createChecklistData } from '../lib/checklistData';
import { useOverviewStore } from '../stores/overviewStore';
import { createTabsStore } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { ChecklistPanel } from './ChecklistPanel';

// Spies on the panel's two costly steps, to show a coin switch does neither before the chart paints.
const work = vi.hoisted(() => ({ evaluate: 0, rank: 0 }));
vi.mock('@scalphelper/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@scalphelper/shared')>();
  return { ...actual, evaluateChecklist: (...args: Parameters<typeof actual.evaluateChecklist>) => (work.evaluate++, actual.evaluateChecklist(...args)) };
});
vi.mock('../stores/watchlistStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/watchlistStore')>();
  return { ...actual, selectVisibleRows: (...args: Parameters<typeof actual.selectVisibleRows>) => (work.rank++, actual.selectVisibleRows(...args)) };
});

afterEach(() => {
  cleanup();
  useWatchlistStore.getState().reset();
  useOverviewStore.getState().reset();
  vi.useRealTimers();
});

const A = 'AUSDT_PERP';
const B = 'BUSDT_PERP';
const symbol = (id: string, patch: Partial<SymbolInfo> = {}): SymbolInfo => ({ id, exchange: 'binance', base: id.slice(0, 1), quote: 'USDT', priceDecimals: 4, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto', ...patch });
const watch = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({ id, price: 1, chgPct: 0, volUsd: 412e6, fundingRate: 0.01, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch });

/** A fake checklistData: records every show and lets the test emit feeds. */
function fakeData() {
  const shows: { symbolId: string; needs: Need[] }[] = [];
  let emit: (feed: ChecklistFeed) => void = () => {};
  const create = ((_deps: unknown, onChange: (feed: ChecklistFeed) => void) => {
    emit = onChange;
    return { show: (symbolId: string, needs: Need[]) => shows.push({ symbolId, needs }), dispose: () => {} };
  }) as unknown as typeof createChecklistData;
  return { create, shows, emit: (feed: ChecklistFeed) => act(() => emit(feed)) };
}

function setup(checklist?: ChecklistRow[]) {
  const onChange = vi.fn();
  const store = createTabsStore({ onChange });
  let n = 0;
  const file = defaultWorkspaceFile(() => `w${++n}`);
  store.getState().hydrate(checklist ? { ...file, settings: { ...file.settings, checklist } } : file);
  store.getState().loadCoin(A);
  const data = fakeData();
  render(<ChecklistPanel store={store} createData={data.create} />);
  return { store, data, onChange };
}

// 4h: ten flat bars, then a sell-off, bounce and lower low that RSI and %K both read as a bullish
// divergence confirmed 3 bars ago. The last closed close is set to the EMA 50 before it, so the
// 4h trend is exactly neutral. D: flat, so trend and divergences are neutral there.
const closes4h = [...new Array<number>(10).fill(bullishCloses()[0]!), ...bullishCloses()].slice(0, 72);
closes4h[70] = emaOf(closes4h.slice(0, 70), 50)[69]!;
const C4H = fromCloses(closes4h);
const C1D = fromCloses(new Array(80).fill(100));
const feedFor = (symbolId: string, candles: Partial<Record<string, Candle[]>> = { '4h': C4H, '1d': C1D }): ChecklistFeed => ({
  symbolId,
  stale: false,
  candles,
  oi: {},
  reasons: { 'oi:4h': 'waiting for Binance limit' },
  ratios: {},
  fundingHist: null,
});

beforeEach(() => {
  useWatchlistStore.getState().setSymbols([symbol(A), symbol(B), symbol('CUSDT_PERP')]);
  useWatchlistStore.getState().applyBatch(true, [watch(A, { volUsd: 412e6, fundingRate: 0.01 }), watch(B, { volUsd: 900e6 }), watch('CUSDT_PERP', { volUsd: 50e6 })]);
});

const rowsShown = () => screen.getAllByRole('listitem').map((li) => li.textContent);
const header = () => screen.getByText(/^Lean:/).closest('header')!.textContent!;

describe('ChecklistPanel', () => {
  it('shows the 15 default rows with their icons and texts for the active coin', () => {
    const { data } = setup();
    data.emit(feedFor(A));
    expect(rowsShown()).toEqual([
      '◆Volume$412M 24h · #2 of 3 crypto · 4h bar 1.0× avg',
      '–Funding0.010 % / 8h',
      'Funding trendn/a · loading',
      'Long/shortn/a · loading',
      'Top tradersn/a · loading',
      '–Crowded side 4hno crowded side',
      'Price / OI 4hn/a · waiting for Binance limit',
      'Exposuren/a · loading',
      'Depthn/a · loading',
      '–Trend 4hat EMA 50 · last candle green',
      '–Trend Dat EMA 50 · last candle flat',
      '▲RSI div 4hbullish · confirmed 3 bars ago',
      '–RSI div Dnone in the last 12 bars',
      '▲Stoch div 4hbullish · confirmed 3 bars ago',
      '–Stoch div Dnone in the last 12 bars',
    ]);
    // The card above names the coin; the checklist has no name line of its own.
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(document.querySelector('.overview-name')!.textContent).toBe('AUSDT');
  });

  it('counts RSI and Stoch divergence on the same timeframe as one vote', () => {
    const { data } = setup();
    data.emit(feedFor(A));
    expect(header()).toContain('Lean: MIXED');
    expect(header()).toContain('1 long · 0 short · 4 neutral');
  });

  it('shows the lean word with the counts', () => {
    const rising = fromCloses(Array.from({ length: 80 }, (_, i) => 100 + i));
    const falling = fromCloses(Array.from({ length: 80 }, (_, i) => 200 - i));
    const flat = fromCloses(new Array(80).fill(100));
    const { data } = setup([
      { id: 'f', defId: 'funding', params: {} },
      { id: 't1', defId: 'trend', params: { tf: '4h' } },
      { id: 't2', defId: 'trend', params: { tf: '1h' } },
      { id: 't3', defId: 'trend', params: { tf: '1d' } },
      { id: 't4', defId: 'trend', params: { tf: '15m' } },
    ]);
    act(() => useWatchlistStore.getState().applyBatch(false, [watch(A, { fundingRate: -0.031 })]));
    data.emit(feedFor(A, { '4h': rising, '1h': rising, '1d': falling, '15m': flat }));
    expect(header()).toContain('Lean: LONG');
    expect(header()).toContain('3 long · 1 short · 1 neutral');
    expect(rowsShown()[0]).toBe('▲Funding−0.031 % / 8h · shorts pay');
    expect(rowsShown()[3]).toBe('▼Trend Dbelow EMA 50 · last candle red');
  });

  it('says not enough data while fewer than 3 votes are in', () => {
    setup();
    expect(header()).toContain('Lean: not enough data');
  });

  it('never contains the words buy, sell, entry, target or stop', async () => {
    const { data } = setup();
    data.emit(feedFor(A));
    const panel = screen.getByRole('region', { name: 'Scalp checklist' });
    expect(panel.textContent).not.toMatch(/\b(buy|sell|entry|target|stop)\b/i);
    await userEvent.click(screen.getByRole('button', { name: 'Checklist settings' }));
    expect(screen.getByRole('dialog').textContent).not.toMatch(/\b(buy|sell|entry|target|stop)\b/i);
  });

  it('shows the footer text', () => {
    setup();
    expect(screen.getByText('Evidence only, not a signal. Closed bars only.')).toBeTruthy();
  });

  it('dims the rows while the feed is stale and names the coin they belong to', () => {
    const { store, data } = setup();
    data.emit(feedFor(A));
    act(() => store.getState().loadCoin(B));
    data.emit({ ...feedFor(A), stale: true });
    const panel = screen.getByRole('region', { name: 'Scalp checklist' });
    expect(panel.querySelector('.checklist-stale')).not.toBeNull();
    expect(header()).toContain('loading BUSDT…');
    expect(rowsShown()[0]).toContain('$412M');
    data.emit(feedFor(B));
    expect(panel.querySelector('.checklist-stale')).toBeNull();
    expect(header()).not.toContain('loading');
    expect(rowsShown()[0]).toContain('$900M 24h · #1 of 3');
  });

  it('does no work on a coin switch until data for the new coin is in', () => {
    const { store, data } = setup();
    const shown = feedFor(A);
    data.emit(shown);
    work.evaluate = 0;
    work.rank = 0;
    // What checklistData does on a switch: the same data, now marked stale.
    act(() => store.getState().loadCoin(B));
    data.emit({ ...shown, stale: true });
    expect(screen.getByRole('region', { name: 'Scalp checklist' }).querySelector('.checklist-stale')).not.toBeNull();
    expect(work).toEqual({ evaluate: 0, rank: 0 });
  });

  it('asks checklistData for the active coin and again when the active tab changes coin', () => {
    const { store, data } = setup();
    expect(data.shows.at(-1)!.symbolId).toBe(A);
    expect(data.shows.at(-1)!.needs.map(needKey)).toEqual([
      'row',
      'candles:4h',
      'fundingHist',
      'candles:1m',
      'ratio:longShort:5m',
      'ratio:longShort:1h',
      'ratio:topTraders:5m',
      'ratio:topTraders:1h',
      'oi:4h',
      'ratio:exposure:5m',
      'depth',
      'candles:1d',
    ]);
    act(() => store.getState().loadCoin(B));
    expect(data.shows.at(-1)!.symbolId).toBe(B);
  });

  it('asks for the card’s data even with no rows', () => {
    const { data } = setup([]);
    const keys = data.shows.at(-1)!.needs.map(needKey);
    for (const key of ['ratio:longShort:5m', 'ratio:topTraders:5m', 'ratio:exposure:5m', 'depth']) expect(keys).toContain(key);
  });

  it('re-evaluates the rows for a new depth reading at most once per 5 s', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { data } = setup();
    act(() => useOverviewStore.getState().setOverview(A));
    data.emit(feedFor(A));
    work.evaluate = 0;
    for (let i = 0; i < 10; i++) {
      act(() => useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: i, bidPct: 50 + i, avgBidPct: 50 + i, bandPct: 1 }));
      act(() => vi.advanceTimersByTime(1000));
    }
    expect(work.evaluate).toBeGreaterThan(0);
    expect(work.evaluate).toBeLessThanOrEqual(3);
    expect(rowsShown().find((r) => r.includes('Depth'))).toContain('within ±1 %');
  });

  it('shows the Depth row as stale once the last reading is over 3 s old', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const { data } = setup();
    act(() => useOverviewStore.getState().setOverview(A));
    data.emit(feedFor(A));
    act(() => useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: 0, bidPct: 55, avgBidPct: 55, bandPct: 1 }));
    act(() => vi.advanceTimersByTime(3000));
    expect(rowsShown().find((r) => r.includes('Depth'))).toContain('within ±1 %');
    act(() => vi.advanceTimersByTime(1000));
    expect(rowsShown().find((r) => r.includes('Depth'))).toBe('Depthn/a · stale');
    act(() => useOverviewStore.getState().onMessage({ type: 'depth', symbol: A, t: 0, bidPct: 56, avgBidPct: 56, bandPct: 1 }));
    // Fresh again at once; the throttle lets the new value through 5 s after the last one.
    expect(rowsShown().find((r) => r.includes('Depth'))).toContain('bids 55.0 %');
    act(() => vi.advanceTimersByTime(1000));
    expect(rowsShown().find((r) => r.includes('Depth'))).toContain('bids 56.0 %');
  });

  it('passes the feed’s ratios and funding samples to the rows', () => {
    const { data } = setup([
      { id: 'ls', defId: 'longShort', params: {} },
      { id: 'ft', defId: 'fundingTrend', params: { window: 10 } },
    ]);
    const HOUR = 3_600_000;
    const start = Date.UTC(2026, 10, 17, 1);
    // 48 hourly points from 50.0 % to 54.7 % long; the newest 5m point is 60 %: longs crowded.
    const hourly = Array.from({ length: 48 }, (_, i) => ({ t: start - (48 - i) * HOUR, long: 0.5 + i * 0.001, short: 0.5 - i * 0.001 }));
    // Predicted funding falling 0.01 % a minute for 10 minutes, inside one 8h period.
    const samples = Array.from({ length: 11 }, (_, i) => ({ t: start + i * 60_000, rate: 0.01 - i * 0.01 }));
    data.emit({
      ...feedFor(A),
      ratios: { 'longShort:5m': [{ t: start, long: 0.6, short: 0.4 }], 'longShort:1h': hourly },
      fundingHist: samples,
    });
    const [longShortRow, trendRow] = rowsShown();
    expect(longShortRow).toMatch(/^▼Long\/short60\.0 % long · 7d p20 .* · accounts crowded long$/);
    expect(trendRow).toBe('▲Funding trendfalling −0.100 % / 8h over 10 min · 10 of 10 steps down');
  });

  it('shows an unknown row as unavailable', () => {
    setup([{ id: 'x', defId: 'someFutureRow', params: {} }, { id: 'f', defId: 'funding', params: {} }]);
    expect(rowsShown()[0]).toBe('someFutureRow · unavailable');
  });

  it('shows the coin and no data when the symbol is not listed', () => {
    const { store } = setup();
    act(() => store.getState().loadCoin('GONEUSDT_PERP'));
    expect(document.querySelector('.overview-name')!.textContent).toBe('GONEUSDT');
    expect(screen.getByText('no data')).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toEqual([]);
  });

  it('ranks volume within the watchlist’s market filter and names it', () => {
    useWatchlistStore.getState().setSymbols([symbol(A), symbol(B), symbol('CUSDT_PERP', { kind: 'tradfi' })]);
    const { store, data } = setup();
    data.emit(feedFor(A));
    expect(rowsShown()[0]).toContain('#2 of 2 crypto');
    act(() => store.getState().setMarketFilter('all'));
    expect(rowsShown()[0]).toContain('#2 of all 3');
  });

  it('funding and volume update from the watchlist store without a new fetch', () => {
    const { data } = setup();
    data.emit(feedFor(A));
    const shows = data.shows.length;
    act(() => useWatchlistStore.getState().applyBatch(false, [watch(A, { fundingRate: 0.08, volUsd: 1.5e9 })]));
    expect(rowsShown()[0]).toContain('$1.50B 24h · #1 of 3');
    expect(rowsShown()[1]).toBe('▼Funding0.080 % / 8h · longs pay');
    expect(data.shows.length).toBe(shows);
  });

  it('settings: changing Price / OI to 1h saves the row and asks for 1h candles and OI', async () => {
    const { store, data, onChange } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Checklist settings' }));
    const row = screen.getByRole('group', { name: 'Price / OI 4h' });
    fireEvent.change(within(row).getByLabelText('Timeframe'), { target: { value: '1h' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    const saved = store.getState().file.settings.checklist!;
    expect(saved.find((r) => r.defId === 'priceOi')!.params.tf).toBe('1h');
    expect(saved).toHaveLength(15);
    expect(onChange).toHaveBeenCalled();
    const needs = data.shows.at(-1)!.needs.map(needKey);
    expect(needs).toContain('candles:1h');
    expect(needs).toContain('oi:1h');
    expect(needs).not.toContain('oi:4h');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('settings: rows can be removed, moved and added', async () => {
    const { store } = setup();
    await userEvent.click(screen.getByRole('button', { name: 'Checklist settings' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Volume' })).getByRole('button', { name: 'Remove' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Trend D' })).getByRole('button', { name: 'Move up' }));
    fireEvent.change(screen.getByLabelText('Add row'), { target: { value: 'trend' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(store.getState().file.settings.checklist!.map((r) => `${r.defId}:${r.params.tf ?? ''}`)).toEqual([
      'funding:',
      'fundingTrend:',
      'longShort:',
      'topTraders:',
      'crowdedSide:4h',
      'priceOi:4h',
      'exposure:',
      'depth:',
      'trend:1d',
      'trend:4h',
      'rsiDiv:4h',
      'rsiDiv:1d',
      'stochDiv:4h',
      'stochDiv:1d',
      'trend:4h',
    ]);
  });

  it('settings: reset to defaults removes the saved checklist', async () => {
    const { store } = setup([{ id: 'f', defId: 'funding', params: { longAt: -0.05 } }]);
    await userEvent.click(screen.getByRole('button', { name: 'Checklist settings' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(store.getState().file.settings).not.toHaveProperty('checklist');
    expect(rowsShown()).toHaveLength(15);
  });

  it('settings: Cancel and Escape change nothing', async () => {
    const { store, onChange } = setup();
    onChange.mockClear();
    await userEvent.click(screen.getByRole('button', { name: 'Checklist settings' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Volume' })).getByRole('button', { name: 'Remove' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Checklist settings' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store.getState().file.settings).not.toHaveProperty('checklist');
    expect(onChange).not.toHaveBeenCalled();
  });
});
