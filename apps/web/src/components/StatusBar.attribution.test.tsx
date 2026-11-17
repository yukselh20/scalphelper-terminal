import { cleanup, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { useStatusStore } from '../stores/statusStore';
import { StatusBar } from './StatusBar';

afterEach(cleanup);

describe('StatusBar attribution', () => {
  it('links to TradingView, the chart library\'s maker, in a new tab', () => {
    render(<StatusBar path="/" />);
    const link = screen.getByRole('link', { name: 'Charts by TradingView' });
    expect(link.getAttribute('href')).toBe('https://www.tradingview.com/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('StatusBar CoinGecko attribution', () => {
  it('links to CoinGecko, the fundamentals source, in a new tab', () => {
    render(<StatusBar path="/" />);
    const link = screen.getByRole('link', { name: 'Data: CoinGecko' });
    expect(link.getAttribute('href')).toBe('https://www.coingecko.com/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('StatusBar workspace note', () => {
  it('shows the last workspace note until it is cleared', () => {
    render(<StatusBar path="/" />);
    act(() => useStatusStore.getState().setWorkspaceNote('Workspace was changed in another window; showing the saved one.'));
    expect(screen.getByText('Workspace was changed in another window; showing the saved one.')).toBeTruthy();
    act(() => useStatusStore.getState().setWorkspaceNote(null));
    expect(screen.queryByText(/another window/)).toBeNull();
  });
});
