import { defaultParams, getIndicator, type IndicatorDef, type TimeframeId } from '@scalphelper/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IndicatorSettings, confirmDelayText } from './IndicatorSettings';

afterEach(cleanup);

const rsi = getIndicator('rsi')!;
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('confirmDelayText', () => {
  it('confirmDelayText: 2 bars is 8 hours on 4h and 2 days on D', () => {
    expect(confirmDelayText(2, '4h')).toBe('on 4h: 8 hours after the pivot bar closes');
    expect(confirmDelayText(2, '1d')).toBe('on D: 2 days after the pivot bar closes');
    expect(confirmDelayText(1, '1m')).toBe('on 1m: 1 minute after the pivot bar closes');
    expect(confirmDelayText(5, '4h')).toBe('on 4h: 20 hours after the pivot bar closes');
    expect(confirmDelayText(3, '30m')).toBe('on 30m: 90 minutes after the pivot bar closes');
    expect(confirmDelayText(1, '1d')).toBe('on D: 1 day after the pivot bar closes');
  });
});

describe('IndicatorSettings: divergence inputs', () => {
  const setup = (def: IndicatorDef = rsi, params = defaultParams(def), tf?: TimeframeId) => {
    const onApply = vi.fn();
    render(<IndicatorSettings def={def} params={params} tf={tf} onApply={onApply} onClose={() => {}} />);
    return { onApply };
  };

  it('puts inputs that share a group under one heading', () => {
    setup();
    const headings = screen.getAllByRole('heading', { name: 'Divergence' });
    expect(headings).toHaveLength(1);
    expect(before(screen.getByLabelText('Length'), headings[0]!)).toBe(true);
    expect(before(screen.getByLabelText('Source'), headings[0]!)).toBe(true);
    expect(before(headings[0]!, screen.getByLabelText('Mark divergences'))).toBe(true);
    expect(before(headings[0]!, screen.getByLabelText('Overbought above'))).toBe(true);
  });

  it('shows the delay under "Confirm after (bars)" and updates it as the number changes', () => {
    setup(rsi, defaultParams(rsi), '4h');
    expect(screen.getByText('on 4h: 8 hours after the pivot bar closes')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Confirm after (bars)'), { target: { value: '3' } });
    expect(screen.getByText('on 4h: 12 hours after the pivot bar closes')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Confirm after (bars)'), { target: { value: '' } });
    expect(screen.queryByText(/after the pivot bar closes/)).toBeNull();
  });

  it('renders a tf input as a select of its options and applies the choice', async () => {
    const def: IndicatorDef = {
      id: 'x',
      name: 'X',
      short: 'X',
      placement: 'pane',
      inputs: [{ key: 'tf', label: 'Timeframe', type: 'tf', default: '4h', options: ['1h', '4h', '1d'] }],
      plots: [],
      format: 'number',
      compute: () => ({ values: {} }),
    };
    const { onApply } = setup(def);
    const select = screen.getByLabelText('Timeframe') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect([...select.options].map((o) => [o.value, o.text])).toEqual([['1h', '1h'], ['4h', '4h'], ['1d', 'D']]);
    expect(select.value).toBe('4h');
    fireEvent.change(select, { target: { value: '1h' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ tf: '1h' });
  });

  it('reset to defaults restores the divergence inputs', async () => {
    const { onApply } = setup(rsi, { ...defaultParams(rsi), div: false, divRight: 5, divZone: true, divLow: 25 });
    expect((screen.getByLabelText('Mark divergences') as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect((screen.getByLabelText('Mark divergences') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Confirm after (bars)') as HTMLInputElement).value).toBe('2');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith(defaultParams(rsi));
  });

  it("reset to defaults uses the pane timeframe's divergence default: off on 5m", async () => {
    const { onApply } = setup(rsi, { ...defaultParams(rsi), div: true }, '5m');
    await userEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect((screen.getByLabelText('Mark divergences') as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ ...defaultParams(rsi), div: false });
  });
});
