import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
