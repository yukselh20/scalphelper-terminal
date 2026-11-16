import { defaultParams, getIndicator } from '@scalphelper/shared';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LegendRow } from '../lib/paneEngine';
import { IndicatorSettings } from './IndicatorSettings';
import { Legend } from './Legend';
import { Menu } from './Menu';

afterEach(cleanup);

const row = (patch: Partial<LegendRow>): LegendRow => ({
  instanceId: 'i1',
  label: 'RSI 14',
  unavailable: false,
  visible: true,
  placement: 'pane',
  hasInputs: true,
  values: [{ text: '61.23', color: '#b28cff' }],
  paneIndex: 1,
  ...patch,
});

describe('Menu', () => {
  const items = [
    { id: '1m', label: '1m' },
    { id: '5m', label: '5m' },
  ];
  const setup = () => {
    const onPick = vi.fn();
    render(
      <>
        <Menu label="1m ▾" ariaLabel="Timeframe" items={items} activeId="1m" onPick={onPick} />
        <button type="button">elsewhere</button>
      </>,
    );
    return { onPick, button: screen.getByRole('button', { name: 'Timeframe' }) };
  };

  it('is closed until its button is clicked', async () => {
    const { button } = setup();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    await userEvent.click(button);
    expect(within(screen.getByRole('menu')).getAllByRole('menuitem').map((el) => el.textContent)).toEqual(['1m', '5m']);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menuitem', { name: '1m' }).getAttribute('aria-current')).toBe('true');
  });

  it('picks an item, closes, and gives the focus back to its button', async () => {
    const { onPick, button } = setup();
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('menuitem', { name: '5m' }));
    expect(onPick).toHaveBeenCalledWith('5m');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('closes on Escape and on a click elsewhere, without picking', async () => {
    const { onPick, button } = setup();
    await userEvent.click(button);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('moves between items with the arrow keys while open', async () => {
    const { onPick, button } = setup();
    await userEvent.click(button);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(onPick).toHaveBeenCalledWith('5m');
  });
});

describe('Legend', () => {
  const handlers = () => ({ onToggle: vi.fn(), onSettings: vi.fn(), onRemove: vi.fn(), onMove: vi.fn() });

  it('shows one row per indicator with its values', () => {
    render(<Legend rows={[row({}), row({ instanceId: 'i2', label: 'BB 20 2', placement: 'overlay', values: [{ text: '1.0', color: '#111' }, { text: '2.0', color: '#222' }] })]} {...handlers()} />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('RSI 14');
    expect(items[0]!.textContent).toContain('61.23');
    expect(items[1]!.textContent).toContain('1.0');
    expect(items[1]!.textContent).toContain('2.0');
  });

  it('calls hide, settings, remove, and move up / down for a sub-pane indicator', async () => {
    const h = handlers();
    render(<Legend rows={[row({})]} {...h} />);
    await userEvent.click(screen.getByRole('button', { name: 'Hide RSI 14' }));
    await userEvent.click(screen.getByRole('button', { name: 'Settings for RSI 14' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move RSI 14 up' }));
    await userEvent.click(screen.getByRole('button', { name: 'Move RSI 14 down' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove RSI 14' }));
    expect(h.onToggle).toHaveBeenCalledWith('i1');
    expect(h.onSettings).toHaveBeenCalledWith('i1');
    expect(h.onMove.mock.calls).toEqual([['i1', -1], ['i1', 1]]);
    expect(h.onRemove).toHaveBeenCalledWith('i1');
  });

  it('offers no move buttons for an overlay and no settings for an indicator without inputs', () => {
    render(<Legend rows={[row({ label: 'BB 20 2', placement: 'overlay' }), row({ instanceId: 'v', label: 'Vol', hasInputs: false })]} {...handlers()} />);
    expect(screen.queryByRole('button', { name: 'Move BB 20 2 up' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Settings for BB 20 2' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Settings for Vol' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Move Vol up' })).toBeTruthy();
  });

  it('offers to show a hidden indicator again', async () => {
    const h = handlers();
    render(<Legend rows={[row({ visible: false, values: [] })]} {...h} />);
    await userEvent.click(screen.getByRole('button', { name: 'Show RSI 14' }));
    expect(h.onToggle).toHaveBeenCalledWith('i1');
  });

  it('renders one list per sub-pane, placed at the top of its pane and clear of the price axis', () => {
    const rows = [row({ instanceId: 'bb', label: 'BB 20 2', placement: 'overlay', paneIndex: 0 }), row({ instanceId: 'v', label: 'Vol', paneIndex: 1 }), row({ instanceId: 'r', label: 'RSI 14', paneIndex: 2 })];
    const boxes = [{ top: 0, height: 300 }, { top: 301, height: 100 }, { top: 402, height: 80 }];
    const { container } = render(<Legend rows={rows} boxes={boxes} axisWidth={64} {...handlers()} />);
    const lists = [...container.querySelectorAll('ul')] as HTMLElement[];
    expect(lists).toHaveLength(3);
    expect(lists.map((l) => l.style.top)).toEqual(['2px', '303px', '404px']);
    expect(lists.map((l) => l.style.right)).toEqual(['68px', '68px', '68px']);
    expect(lists.map((l) => l.style.maxHeight)).toEqual(['298px', '98px', '78px']);
    expect(within(lists[1]!).getByRole('listitem').textContent).toContain('Vol');
    expect(within(lists[2]!).getByRole('listitem').textContent).toContain('RSI 14');
  });

  it('says an unknown indicator is unavailable and still lets it be removed', async () => {
    const h = handlers();
    render(<Legend rows={[row({ label: 'my-script', unavailable: true, hasInputs: false, values: [] })]} {...h} />);
    expect(screen.getByRole('listitem').textContent).toContain('unavailable');
    expect(screen.queryByRole('button', { name: 'Hide my-script' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Remove my-script' }));
    expect(h.onRemove).toHaveBeenCalledWith('i1');
  });
});

describe('IndicatorSettings', () => {
  const bb = getIndicator('bb')!;
  const setup = (params = defaultParams(bb)) => {
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(<IndicatorSettings def={bb} params={params} onApply={onApply} onClose={onClose} />);
    return { onApply, onClose };
  };

  it('is a dialog with one field per input', () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: 'Bollinger Bands settings' });
    expect((within(dialog).getByLabelText('Length') as HTMLInputElement).value).toBe('20');
    expect((within(dialog).getByLabelText('Deviations') as HTMLInputElement).value).toBe('2');
    expect((within(dialog).getByLabelText('Source') as HTMLSelectElement).value).toBe('close');
  });

  it('applies the edited values', async () => {
    const { onApply, onClose } = setup();
    fireEvent.change(screen.getByLabelText('Length'), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText('Deviations'), { target: { value: '2.5' } });
    fireEvent.change(screen.getByLabelText('Source'), { target: { value: 'hl2' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ length: 50, mult: 2.5, source: 'hl2' });
    expect(onClose).toHaveBeenCalled();
  });

  it('clamps to the input limits and falls back to the default for an empty field', async () => {
    const { onApply } = setup();
    fireEvent.change(screen.getByLabelText('Length'), { target: { value: '99999' } });
    fireEvent.change(screen.getByLabelText('Deviations'), { target: { value: '' } });
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ length: 1000, mult: 2, source: 'close' });
  });

  it('resets the fields to the defaults', async () => {
    const { onApply } = setup({ length: 77, mult: 3, source: 'open' });
    expect((screen.getByLabelText('Length') as HTMLInputElement).value).toBe('77');
    await userEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect((screen.getByLabelText('Length') as HTMLInputElement).value).toBe('20');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith({ length: 20, mult: 2, source: 'close' });
  });

  it('closes on Escape and on Cancel without applying', async () => {
    const { onApply, onClose } = setup();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onApply).not.toHaveBeenCalled();
  });
});
