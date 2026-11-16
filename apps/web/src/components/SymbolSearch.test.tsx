import type { SymbolInfo } from '@scalphelper/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobalStepping } from '../lib/globalKeys';
import { useWatchlistStore } from '../stores/watchlistStore';
import { SymbolSearch } from './SymbolSearch';

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace(/USDT_PERP$/, ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 3, fundingIntervalHours: 8, kind: 'crypto' });

beforeEach(() => {
  useWatchlistStore.getState().setSymbols(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'ETHFIUSDT_PERP', 'SOLUSDT_PERP', 'WETHUSDT_PERP'].map(sym));
});
afterEach(cleanup);

function setup() {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(<SymbolSearch onPick={onPick} onClose={onClose} />);
  return { onPick, onClose, input: screen.getByRole('textbox') };
}
const shown = () => screen.getAllByRole('option').map((o) => o.textContent);

describe('SymbolSearch', () => {
  it('is a dialog with the search box focused', () => {
    const { input } = setup();
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it('filters the symbols by the typed text, names starting with it first', async () => {
    const { input } = setup();
    await userEvent.type(input, 'eth');
    expect(shown()).toEqual(['ETH', 'ETHFI', 'WETH']);
  });

  it('picks the first match on Enter', async () => {
    const { input, onPick } = setup();
    await userEvent.type(input, 'sol{Enter}');
    expect(onPick).toHaveBeenCalledWith('SOLUSDT_PERP');
  });

  it('picks a clicked symbol', async () => {
    const { input, onPick } = setup();
    await userEvent.type(input, 'eth');
    await userEvent.click(screen.getByRole('option', { name: 'ETHFI' }));
    expect(onPick).toHaveBeenCalledWith('ETHFIUSDT_PERP');
  });

  it('closes on Escape without picking', async () => {
    const { onPick, onClose } = setup();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('keeps Up / Down from stepping the watchlist while open', async () => {
    const stepper = { keyDown: vi.fn(), keyUp: vi.fn() };
    const remove = installGlobalStepping(window, stepper);
    try {
      setup();
      await userEvent.click(screen.getAllByRole('option')[0]!.parentElement!);
      await userEvent.keyboard('{ArrowDown}{ArrowUp}');
      expect(stepper.keyDown).not.toHaveBeenCalled();
    } finally {
      remove();
    }
  });
});
