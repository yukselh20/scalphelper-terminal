import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfirmDialog, PromptDialog } from './Dialogs';

afterEach(cleanup);

describe('PromptDialog', () => {
  it('is a dialog with its field focused and filled', () => {
    render(<PromptDialog title="Rename list" initial="Mine" onSubmit={() => {}} onClose={() => {}} />);
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(screen.getByRole('dialog', { name: 'Rename list' })).toBeTruthy();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe('Mine');
  });

  it('submits the typed value on Enter and shows an error it is given', async () => {
    const onSubmit = vi.fn();
    const { rerender } = render(<PromptDialog title="New list" onSubmit={onSubmit} onClose={() => {}} />);
    await userEvent.type(screen.getByRole('textbox'), 'Longs{Enter}');
    expect(onSubmit).toHaveBeenCalledWith('Longs');
    rerender(<PromptDialog title="New list" error="That name is taken." onSubmit={onSubmit} onClose={() => {}} />);
    expect(screen.getByRole('alert').textContent).toBe('That name is taken.');
  });

  it('closes on Escape and on Cancel', async () => {
    const onClose = vi.fn();
    render(<PromptDialog title="New list" onSubmit={() => {}} onClose={onClose} />);
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('ConfirmDialog', () => {
  it('focuses the confirm button, confirms, and closes on Escape', async () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(<ConfirmDialog title="Clear Signals?" body="All 3 symbols are removed." confirmLabel="Clear" onConfirm={onConfirm} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Clear Signals?' })).toBeTruthy();
    expect(screen.getByText('All 3 symbols are removed.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Clear' }));
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
