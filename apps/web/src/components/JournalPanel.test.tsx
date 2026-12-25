import type { SymbolInfo, TradeContext, TradeView } from '@scalphelper/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { doneTrade } from '../../../../packages/shared/src/testTrades';
import { canVoid } from '../lib/journalText';
import { createJournalStore } from '../stores/journalStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { JournalPanel, type JournalActions } from './JournalPanel';

const COIN = 'AUSDT_PERP';
const symbol: SymbolInfo = { id: COIN, exchange: 'binance', base: 'A', quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' };
beforeEach(() => {
  useWatchlistStore.getState().setSymbols([symbol]);
  useWatchlistStore.getState().applyBatch(true, [{ id: COIN, price: 101, chgPct: 1, volUsd: 1, fundingRate: 0, nextFundingTime: null, oiUsd: null, oiChgPct: null }]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const openTrade = (patch: Partial<TradeView> = {}) => doneTrade(1, 0, 0, { t: Date.now() - 60_000, exit: null, result: null, ...patch });

function setup(trades: TradeView[], patch: Partial<JournalActions> = {}) {
  const store = createJournalStore(async () => ({ rev: 1, now: null, trades, notices: [] }));
  store.setState({ trades, loaded: true });
  const actions: JournalActions = { close: vi.fn(async () => {}), voidTrade: vi.fn(async () => {}), moveStop: vi.fn(async () => {}), open: vi.fn(), logTrade: vi.fn(), ...patch };
  render(<JournalPanel store={store} actions={actions} />);
  return { store, actions };
}
const stats = () => userEvent.click(screen.getByRole('tab', { name: 'Stats' }));
const many = (n: number, days: number, net: (i: number) => number, patch: (i: number) => Partial<TradeView> = () => ({})) => Array.from({ length: n }, (_, i) => doneTrade(i, net(i), i % days, patch(i)));

describe('Trades', () => {
  it('an open trade shows what closing now would make, and closes after a question', async () => {
    const { actions } = setup([openTrade()]);
    expect(screen.getByText('+0.86 % · +0.43 R')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close AUSDT' }));
    expect(screen.getByText(/No order is placed/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close trade' }));
    expect(actions.close).toHaveBeenCalledWith('trade-1');
  });

  it('Void is offered for 5 minutes only and needs a reason; a refusal is shown', async () => {
    const { actions } = setup([openTrade()], { voidTrade: vi.fn(async () => Promise.reject(new Error('The stop was already touched'))) });
    await userEvent.click(screen.getByRole('button', { name: 'Void' }));
    await userEvent.type(screen.getByLabelText('Reason'), 'wrong coin{Enter}');
    expect(actions.voidTrade).toHaveBeenCalledWith('trade-1', 'wrong coin');
    expect(screen.getByRole('alert').textContent).toBe('The stop was already touched');
    cleanup();
    setup([openTrade({ t: Date.now() - 5 * 60_000 - 1000 })]);
    expect(screen.queryByRole('button', { name: 'Void' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Close AUSDT' })).toBeTruthy();
  });

  it('the stop of an open trade has a field; a refusal is shown', async () => {
    const { actions } = setup([openTrade()]);
    const field = screen.getByRole('textbox', { name: 'Stop of AUSDT' }) as HTMLInputElement;
    expect(field.value).toBe('98.00');
    await userEvent.clear(field);
    await userEvent.type(field, '99.5{Enter}');
    expect(actions.moveStop).toHaveBeenCalledWith('trade-1', 99.5);
    cleanup();
    setup([openTrade()], { moveStop: vi.fn(async () => Promise.reject(new Error('The stop of a long can only be moved up, from 98'))) });
    await userEvent.type(screen.getByRole('textbox', { name: 'Stop of AUSDT' }), '1{Enter}');
    expect(screen.getByRole('alert').textContent).toBe('The stop of a long can only be moved up, from 98');
  });

  it('the stop field follows a move made elsewhere, sends nothing for the same or no price, and goes with the trade', async () => {
    const trade = openTrade();
    const { store, actions } = setup([trade]);
    const field = () => screen.queryByRole('textbox', { name: 'Stop of AUSDT' }) as HTMLInputElement | null;
    await userEvent.type(field()!, '{Enter}');
    await userEvent.clear(field()!);
    await userEvent.type(field()!, '{Enter}');
    await userEvent.type(field()!, 'abc{Enter}');
    expect(actions.moveStop).not.toHaveBeenCalled();
    act(() => store.setState({ trades: [{ ...trade, stopMoves: [{ t: trade.t, from: 98, to: 99 }] }] }));
    expect(field()!.value).toBe('99.00');
    act(() => store.setState({ trades: [{ ...trade, closeAskedAt: 5 }] }));
    expect(field()).toBeNull();
  });

  it('says how often the stop was moved, and lists the moves; one that never held is not counted', async () => {
    const t = Date.now() - 600_000;
    const stopMoves = [{ t: t + 60_000, from: 98, to: 99 }, { t: t + 120_000, from: 99, to: 101 }];
    setup([openTrade({ t, stopMoves })]);
    expect(screen.getByText('stop moved 2x')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show details of AUSDT' }));
    expect(screen.getByText(/98\.00 \(2\.00 % away\)/)).toBeTruthy();
    expect(screen.getByText(/98\.00 → 99\.00$/)).toBeTruthy();
    expect(screen.getByText(/99\.00 → 101\.00$/)).toBeTruthy();
    cleanup();
    setup([doneTrade(1, 1, 0, { t, stopMoves, exit: { ...doneTrade(1, 1, 0).exit!, t: t + 121_000 } })]);
    expect(screen.getByText('stop moved 1x')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show details of AUSDT' }));
    expect(screen.getByText(/99\.00 → 101\.00 · never in force: the trade ended first/)).toBeTruthy();
    cleanup();
    setup([openTrade()]);
    expect(screen.queryByText(/stop moved/)).toBeNull();
  });

  it('a trade waiting for data says pending and why, and Stats counts it', async () => {
    setup([openTrade({ waiting: 'waiting for 1m candles from Binance' }), doneTrade(2, 1, 0)]);
    expect(screen.getByText('pending')).toBeTruthy();
    await userEvent.click(screen.getAllByRole('button', { name: 'Show details of AUSDT' })[0]!);
    expect(screen.getByText('waiting for 1m candles from Binance')).toBeTruthy();
    await stats();
    expect(within(screen.getByRole('region', { name: 'Paper trades' })).getByText('1 pending: not in these numbers yet')).toBeTruthy();
  });

  it('a void that is still checked offers nothing more; a refused one says so', async () => {
    setup([openTrade({ voidAskedAt: 5 }), doneTrade(2, -1, 0, { voidAskedAt: 5, symbol: 'BUSDT_PERP' })]);
    expect(screen.queryByRole('button', { name: /^(Close|Void)/ })).toBeNull();
    expect(screen.getByText('pending')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show details of AUSDT' }));
    expect(screen.getByText('asked, being checked against the data up to the click')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show details of BUSDT' }));
    expect(screen.getByText('refused: the trade had ended before the click')).toBeTruthy();
  });

  it("the 5 minutes run on Binance's time, not the PC's", () => {
    const hour = 3_600_000;
    // The PC is an hour ahead: the trade is one minute old, not 61.
    const { store } = setup([openTrade({ t: Date.now() - hour - 60_000 })]);
    expect(screen.queryByRole('button', { name: 'Void' })).toBeNull();
    act(() => store.setState({ clockOffset: -hour }));
    expect(screen.getByRole('button', { name: 'Void' })).toBeTruthy();
  });

  it('a closed or void trade offers neither; void trades stay in the list', () => {
    setup([doneTrade(1, 1, 0), doneTrade(2, -2, 0, { void: { t: 0, reason: 'x' } })]);
    expect(screen.queryByRole('button', { name: /^(Close|Void)/ })).toBeNull();
    expect(screen.getByText('by hand')).toBeTruthy();
    expect(screen.getByText('void · would have ended: by hand')).toBeTruthy();
  });

  it('shows the locked reason and context', async () => {
    const context = {
      ...doneTrade(1, 0, 0).fast, longShort: { longPct: 61.2, percentile: 88.4 }, checklist: { lean: { lean: 'short', long: 1, short: 4, neutral: 2 }, rows: [{ label: 'Trend 4h', lean: 'short', text: 'below EMA 50' }] },
      ...Object.fromEntries(['rsiDiv4h', 'rsiDiv1d', 'stochDiv4h', 'stochDiv1d', 'btcTrend4h', 'btcTrend1d'].map((k) => [k, { lean: 'neutral', text: `${k} text` }])),
      missing: { 'order book': 'not read within 60 s' }, sealedAt: 0,
    } as unknown as TradeContext;
    setup([doneTrade(1, 1, 0, { context, note: 'swept the low' })]);
    await userEvent.click(screen.getByRole('button', { name: 'Show details of AUSDT' }));
    for (const text of ['OI · swept the low', '61.2 % long · percentile 88 of 7 days', 'n/a · not read within 60 s', 'SHORT · 1 long · 4 short · 2 neutral', '#12 of 500 crypto · $50.0M', '+0.25 % for a long']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
  });
});

describe('Stats', () => {
  const section = (name: string) => within(screen.getByRole('region', { name }));

  it('under 30 trades: too few to judge, and no number', async () => {
    setup([...many(29, 29, () => 5), doneTrade(90, -3, 0, { void: { t: 0, reason: 'x' } })]);
    await stats();
    const paper = section('Paper trades');
    expect(paper.getByText('too few to judge (29 of 30 trades, 29 of 15 days)')).toBeTruthy();
    expect(paper.getByText('1 void, mean −1.50 R')).toBeTruthy();
    expect(paper.queryByRole('table')).toBeNull();
    expect(section('Real trades').getByText(/0 of 30 trades/)).toBeTruthy();
  });

  it('a void is offered only while it can be given', () => {
    const t = openTrade();
    const can = (patch: Partial<TradeView>, after = 0) => canVoid({ ...t, ...patch }, t.t + after, 300_000);
    expect([can({}), can({}, 300_000), can({}, 300_001)]).toEqual([true, true, false]);
    expect([can({ voidAskedAt: 5 }), can({ closeAskedAt: 5 }), can({ void: { t: 1, reason: 'x' } }), can({ exit: doneTrade(1, 1, 0).exit })]).toEqual([false, false, false, false]);
  });

  it('says how many trades have a minute that could not be checked', async () => {
    setup([doneTrade(1, 1, 0, { exit: { ...doneTrade(1, 1, 0).exit!, partial: true } })]);
    await userEvent.click(screen.getByRole('button', { name: 'Show details of AUSDT' }));
    expect(screen.getByText(/a minute could not be checked any more/)).toBeTruthy();
    await stats();
    expect(section('Paper trades').getByText('1 with a minute that could not be checked')).toBeTruthy();
  });

  it('30 trades: numbers, labelled early, with net and net − BTC side by side; splits are information only', async () => {
    setup(many(30, 15, () => 1, (i) => ({ mode: 'real', side: i === 0 ? 'short' : 'long' })));
    await stats();
    const real = section('Real trades');
    expect(real.getByText('early, no verdict (30 of 100 trades)')).toBeTruthy();
    const [all, splits] = real.getAllByRole('table');
    const cells = within(within(all!).getAllByRole('row')[1]!).getAllByRole('cell').map((c) => c.textContent);
    expect(cells).toEqual(['30', '15', '100 %', '+0.50 R', '+1.00 %', '+0.75 %', '+1.00 % [+1.00 %, +1.00 %]', '–', '–', '–']);
    expect(real.getByText(/information only/)).toBeTruthy();
    expect(within(splits!).getAllByText('too few to judge')).toHaveLength(1 + 1);
  });

  it('splits by stop moved or not, as information only', async () => {
    const at = (i: number) => doneTrade(i, 0, i % 15).t;
    setup(many(30, 15, () => 1, (i) => (i < 2 ? { stopMoves: [{ t: at(i) - 60_000, from: 98, to: 99 }] } : {})));
    await stats();
    const paper = section('Paper trades');
    expect(paper.getByText('By side, confidence, tag and stop moved: information only')).toBeTruthy();
    const cells = (name: string) => within(paper.getByRole('rowheader', { name }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent);
    expect(cells('Stop moved').slice(0, 1)).toEqual(['2']);
    expect(cells('Stop not moved').slice(0, 1)).toEqual(['28']);
  });

  it.each([
    [() => 1, /^Making money/],
    [() => -1, /^Losing money/],
    [(i: number) => (i % 20 < 10 ? 1 : -1), /^Not proven/],
  ])('from 100 trades: the verdict', async (net, text) => {
    setup(many(100, 20, net));
    await stats();
    expect(section('Paper trades').getByText(text)).toBeTruthy();
  });

  it('follows the store', async () => {
    const { store } = setup([]);
    expect(screen.getByText(/No trade logged yet/)).toBeTruthy();
    act(() => store.setState({ notices: ['one was changed outside the app'], problem: 'Backend offline' }));
    expect(screen.getByText('one was changed outside the app')).toBeTruthy();
    expect(screen.getByText('The journal could not be read: Backend offline')).toBeTruthy();
  });
});
