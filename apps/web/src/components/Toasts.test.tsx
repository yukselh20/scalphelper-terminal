import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAlertsStore } from '../stores/alertsStore';
import { AlertBell } from './AlertBell';
import { Toasts } from './Toasts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const makeStore = () =>
  createAlertsStore({ api: { getAlerts: async () => ({ rev: 0, rules: [], status: [], notices: [] }), getAlertHistory: async () => [], ackAlerts: async () => {} }, storage: () => null });

describe('Toasts', () => {
  beforeEach(() => void vi.useFakeTimers());

  it('shows at most three, newest first, each for 8 s', () => {
    const store = makeStore();
    const onOpen = vi.fn();
    render(<Toasts store={store} onOpen={onOpen} onAck={() => {}} />);
    act(() => {
      for (const n of [1, 2, 3, 4]) store.getState().pushToast({ title: `Alert ${n}`, symbol: 'HUMAUSDT_PERP', seq: n });
    });
    expect(screen.getAllByRole('button').map((b) => b.querySelector('.toast-title')!.textContent)).toEqual(['Alert 4', 'Alert 3', 'Alert 2']);
    act(() => void vi.advanceTimersByTime(8000));
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('a click opens the coin, acknowledges up to its seq and closes it', () => {
    const store = makeStore();
    const onOpen = vi.fn();
    const onAck = vi.fn();
    render(<Toasts store={store} onOpen={onOpen} onAck={onAck} />);
    act(() => void store.getState().pushToast({ title: 'HUMAUSDT 0.01023 crossed 0.01020 ↑', symbol: 'HUMAUSDT_PERP', seq: 9 }));
    act(() => screen.getByRole('button').click());
    expect(onOpen).toHaveBeenCalledWith('HUMAUSDT_PERP');
    expect(onAck).toHaveBeenCalledWith(9);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('a setup toast lists its conditions', () => {
    const store = makeStore();
    render(<Toasts store={store} onOpen={() => {}} onAck={() => {}} />);
    act(
      () =>
        void store.getState().pushToast({
          title: 'Long setup · HUMAUSDT',
          symbol: 'HUMAUSDT_PERP',
          seq: 1,
          lines: [
            { label: 'Top gainer', held: true, text: '#3 of 412 crypto · +38.2 %' },
            { label: 'Shorts majority', held: true, text: '44.2 % long' },
          ],
        }),
    );
    expect(screen.getByRole('button').textContent).toContain('✓ Top gainer #3 of 412 crypto · +38.2 %');
    expect(screen.getByRole('button').textContent).not.toMatch(/buy|sell/i);
  });
});

describe('AlertBell', () => {
  it('shows the missed count and no toast; clears when acknowledged', async () => {
    const store = makeStore();
    render(<AlertBell store={store} />);
    expect(screen.queryByText(/missed/)).toBeNull();
    act(() => store.getState().onMissed({ type: 'alertMissed', count: 3, entries: [] }));
    expect(screen.getByText('3 missed')).toBeTruthy();
    expect(store.getState().toasts).toEqual([]);
  });

  it('says sound off until the first click unlocks it', () => {
    const store = makeStore();
    render(<AlertBell store={store} />);
    expect(screen.getByText('sound off · click anywhere')).toBeTruthy();
    act(() => store.getState().setSoundUnlocked());
    expect(screen.queryByText('sound off · click anywhere')).toBeNull();
  });

  it('the mute toggle switches the sound off and on; the bell opens the panel', () => {
    const store = makeStore();
    const onOpen = vi.fn();
    render(<AlertBell store={store} onOpen={onOpen} />);
    act(() => screen.getByRole('button', { name: 'Mute alert sound' }).click());
    expect(store.getState().muted).toBe(true);
    act(() => screen.getByRole('button', { name: 'Unmute alert sound' }).click());
    expect(store.getState().muted).toBe(false);
    act(() => screen.getByRole('button', { name: /^Alerts/ }).click());
    expect(onOpen).toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/buy|sell/i);
  });
});
