import type { SymbolInfo, TradeInput, TradeView } from '@scalphelper/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TradeDraft } from '../journalPage';
import { useWatchlistStore } from '../stores/watchlistStore';
import { TradeForm } from './TradeForm';

const COIN = 'HUMAUSDT_PERP';
const symbol: SymbolInfo = { id: COIN, exchange: 'binance', base: 'HUMA', quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' };

beforeEach(() => {
  window.localStorage.clear();
  useWatchlistStore.getState().setSymbols([symbol]);
  useWatchlistStore.getState().applyBatch(true, [{ id: COIN, price: 100, chgPct: 1, volUsd: 1, fundingRate: 0, nextFundingTime: null, oiUsd: null, oiChgPct: null }]);
});
afterEach(cleanup);

function setup(draft: Partial<TradeDraft> = { side: 'long', stop: 98 }, onLog = vi.fn(async (_: TradeInput) => ({}) as TradeView), usedTags: string[] = []) {
  const onClose = vi.fn();
  render(<TradeForm draft={{ symbol: COIN, ...draft }} usedTags={usedTags} onLog={onLog} onClose={onClose} />);
  return { onLog, onClose };
}

describe('TradeForm', () => {
  it('from the chart: a tag, a confidence, Enter', async () => {
    const { onLog, onClose } = setup({ side: 'long', stop: 98, alertSeq: 7 });
    expect(screen.getByText('stop 2.00 % away')).toBeTruthy();
    await userEvent.click(screen.getByRole('checkbox', { name: 'OI' }));
    await userEvent.click(screen.getByRole('radio', { name: '3' }));
    await userEvent.keyboard('{Enter}');
    expect(onLog).toHaveBeenCalledTimes(1);
    expect(onLog).toHaveBeenCalledWith({ id: expect.stringMatching(/^[\w-]{8,64}$/), symbol: COIN, side: 'long', mode: 'paper', stop: 98, target: null, tags: ['OI'], note: '', confidence: 3, alertSeq: 7 });
    expect(onClose).toHaveBeenCalled();
  });

  it('says what is missing and sends nothing', async () => {
    const { onLog } = setup({});
    const save = screen.getByRole('button', { name: 'Save' });
    await userEvent.click(save);
    expect(screen.getByRole('alert').textContent).toBe('Pick Long or Short');
    await userEvent.click(screen.getByRole('radio', { name: 'Short' }));
    await userEvent.click(save);
    expect(screen.getByRole('alert').textContent).toBe('A stop price is needed');
    await userEvent.type(screen.getByLabelText('Stop'), '102');
    await userEvent.click(save);
    expect(screen.getByRole('alert').textContent).toBe('Pick at least one tag');
    await userEvent.type(screen.getByLabelText('Another tag'), 'gut');
    await userEvent.click(save);
    // No confidence is chosen for the user.
    expect(screen.getByRole('alert').textContent).toBe('Pick a confidence of 1, 2 or 3');
    expect(onLog).not.toHaveBeenCalled();
  });

  it('warns while typing about a stop on the wrong side or too close', async () => {
    setup({ side: 'long' });
    const stop = screen.getByLabelText('Stop');
    await userEvent.type(stop, '101');
    expect(screen.getByText(/must be below the price/)).toBeTruthy();
    await userEvent.clear(stop);
    await userEvent.type(stop, '99.8');
    expect(screen.getByText(/at least 0.3 %/)).toBeTruthy();
  });

  it("keeps the form and shows the server's refusal; a second try is the same trade", async () => {
    const onLog = vi.fn(async (_: TradeInput): Promise<TradeView> => {
      throw new Error('A paper trade on this coin is still open. Close it first.');
    });
    const { onClose } = setup(undefined, onLog);
    await userEvent.click(screen.getByRole('checkbox', { name: 'level' }));
    await userEvent.click(screen.getByRole('radio', { name: '1' }));
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('alert').textContent).toContain('still open');
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard('{Enter}');
    expect(onLog.mock.calls[0]![0].id).toBe(onLog.mock.calls[1]![0].id);
  });

  it('remembers real or paper, and offers own earlier tags once', async () => {
    setup(undefined, undefined, ['gut', 'oi']);
    expect(screen.getAllByRole('checkbox', { name: /^(OI|oi)$/ })).toHaveLength(1);
    await userEvent.click(screen.getByRole('radio', { name: 'Real' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'gut' }));
    await userEvent.click(screen.getByRole('radio', { name: '2' }));
    await userEvent.keyboard('{Enter}');
    cleanup();
    setup();
    expect((screen.getByRole('radio', { name: 'Real' }) as HTMLInputElement).checked).toBe(true);
  });
});
