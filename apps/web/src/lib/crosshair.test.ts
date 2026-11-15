import { describe, expect, it, vi } from 'vitest';
import { containingBarTime, createCrosshairHub } from './crosshair';

const utc = (text: string) => Date.parse(`${text}Z`) / 1000;

describe('containingBarTime', () => {
  const t = utc('2026-11-13T14:37:20'); // a Friday

  it.each([
    ['1m', '2026-11-13T14:37:00'],
    ['5m', '2026-11-13T14:35:00'],
    ['15m', '2026-11-13T14:30:00'],
    ['30m', '2026-11-13T14:30:00'],
    ['1h', '2026-11-13T14:00:00'],
    ['4h', '2026-11-13T12:00:00'],
    ['1d', '2026-11-13T00:00:00'],
    ['1w', '2026-11-09T00:00:00'], // Binance weeks open on Monday
    ['1mo', '2026-11-01T00:00:00'],
  ] as const)('%s bar that contains the moment opens at %s', (tf, open) => {
    expect(containingBarTime(t, tf)).toBe(utc(open));
  });

  it('a bar open time maps to itself', () => {
    expect(containingBarTime(utc('2026-11-09T00:00:00'), '1w')).toBe(utc('2026-11-09T00:00:00'));
    expect(containingBarTime(utc('2026-11-08T23:59:59'), '1w')).toBe(utc('2026-11-02T00:00:00'));
    expect(containingBarTime(utc('2026-12-01T00:00:00'), '1mo')).toBe(utc('2026-12-01T00:00:00'));
    expect(containingBarTime(utc('2026-11-13T16:00:00'), '4h')).toBe(utc('2026-11-13T16:00:00'));
  });
});

describe('crosshair hub', () => {
  const setup = () => {
    const hub = createCrosshairHub();
    const a = { tf: '1m' as const, setCrosshair: vi.fn() };
    const b = { tf: '4h' as const, setCrosshair: vi.fn() };
    const c = { tf: '1d' as const, setCrosshair: vi.fn() };
    hub.register('a', a);
    hub.register('b', b);
    hub.register('c', c);
    return { hub, a, b, c };
  };

  it('shows the moment hovered in one pane on the containing bar of every other pane', () => {
    const { hub, a, b, c } = setup();
    hub.moved('a', utc('2026-11-13T14:37:00'));
    expect(a.setCrosshair).not.toHaveBeenCalled();
    expect(b.setCrosshair).toHaveBeenCalledWith(utc('2026-11-13T12:00:00'));
    expect(c.setCrosshair).toHaveBeenCalledWith(utc('2026-11-13T00:00:00'));
  });

  it('clears the others when the pointer leaves', () => {
    const { hub, a, b } = setup();
    hub.moved('b', null);
    expect(a.setCrosshair).toHaveBeenCalledWith(null);
    expect(b.setCrosshair).not.toHaveBeenCalled();
  });

  it('forgets a pane that was unregistered', () => {
    const { hub, b, c } = setup();
    hub.unregister('b');
    hub.moved('a', 1000);
    expect(b.setCrosshair).not.toHaveBeenCalled();
    expect(c.setCrosshair).toHaveBeenCalled();
  });

  it('follows a pane whose timeframe changed', () => {
    const { hub, b } = setup();
    hub.register('b', { tf: '1h', setCrosshair: b.setCrosshair });
    hub.moved('a', utc('2026-11-13T14:37:00'));
    expect(b.setCrosshair).toHaveBeenCalledWith(utc('2026-11-13T14:00:00'));
  });
});
