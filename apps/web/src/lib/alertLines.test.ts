import { axisFormat, type AlertRule } from '@scalphelper/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { createAlertGestures, directionFor, hitLine, linesFor, roundToFormat, type AlertLine, type GestureDeps } from './alertLines';

const HUMA = axisFormat('price', { priceDecimals: 5, qtyDecimals: 0 });
const price = (id: string, symbol: string, level: number, patch: Partial<AlertRule> = {}): AlertRule =>
  ({ id, kind: 'price', name: 'Price', enabled: true, scope: { kind: 'coin', symbol }, params: { level, direction: 'up', repeat: false }, cooldownMs: 3_600_000, createdAt: 0, ...patch }) as AlertRule;

describe('linesFor', () => {
  it("draws the coin's enabled price rules, labelled in the coin's format with the direction", () => {
    const rules: AlertRule[] = [
      price('a', 'HUMAUSDT_PERP', 0.0102),
      price('b', 'HUMAUSDT_PERP', 0.009, { params: { level: 0.009, direction: 'down', repeat: true } } as Partial<AlertRule>),
      price('off', 'HUMAUSDT_PERP', 0.011, { enabled: false }),
      price('other', 'BTCUSDT_PERP', 95_000),
      { id: 'o', kind: 'oiChange', name: 'OI change', enabled: true, scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { windowMin: 15, thresholdPct: 5, direction: 'rise' }, cooldownMs: 3_600_000, createdAt: 0 },
    ];
    expect(linesFor('HUMAUSDT_PERP', rules, HUMA)).toEqual([
      { id: 'a', price: 0.0102, label: 'alert 0.01020 ↑' },
      { id: 'b', price: 0.009, label: 'alert 0.00900 ↓' },
    ]);
  });
});

describe('hitLine', () => {
  const lines: AlertLine[] = [{ id: 'a', price: 1, label: '' }];
  const yOf = () => 100;
  it('finds a line within 4 px and none beyond', () => {
    expect(hitLine(103, lines, yOf)).toBe('a');
    expect(hitLine(96, lines, yOf)).toBe('a');
    expect(hitLine(105, lines, yOf)).toBeNull();
  });
  it('picks the nearest of two close lines, and none when the price has no position', () => {
    const two: AlertLine[] = [
      { id: 'a', price: 1, label: '' },
      { id: 'b', price: 2, label: '' },
    ];
    expect(hitLine(102, two, (p) => (p === 1 ? 100 : 103))).toBe('b');
    expect(hitLine(100, lines, () => null)).toBeNull();
  });
});

describe('directionFor', () => {
  it('a level at or above the price is crossed going up, below it going down', () => {
    expect(directionFor(0.0102, 0.0098)).toBe('up');
    expect(directionFor(0.0098, 0.0098)).toBe('up');
    expect(directionFor(0.009, 0.0098)).toBe('down');
  });
});

describe('roundToFormat', () => {
  it("rounds to the coin's price step", () => {
    expect(roundToFormat(0.0101987, HUMA)).toBe(0.0102);
    expect(roundToFormat(95_123.456, axisFormat('price', { priceDecimals: 1, qtyDecimals: 3 }))).toBe(95_123.5);
  });
});

/** Prices map to y = 1000 - price * 10000 (0.0100 at y 900). */
function gestures(rules: AlertRule[], api: Partial<GestureDeps['api']> = {}) {
  const previews = new Map<string, number>();
  const toasts: string[] = [];
  const calls: string[] = [];
  const deps: GestureDeps = {
    symbol: () => 'HUMAUSDT_PERP',
    format: () => HUMA,
    lastPrice: () => 0.0098,
    lines: () => linesFor('HUMAUSDT_PERP', rules, HUMA).map((l) => ({ ...l, price: previews.get(l.id) ?? l.price })),
    rule: (id) => rules.find((r) => r.id === id),
    yOf: (p) => 1000 - p * 10_000,
    priceAt: (y) => (1000 - y) / 10_000,
    preview: (id, p) => {
      calls.push(`preview ${id} ${p}`);
      if (p === null) previews.delete(id);
      else previews.set(id, p);
    },
    api: {
      createAlert: vi.fn(async (rule: unknown) => rule as AlertRule),
      updateAlert: vi.fn(async (_id: string, rule: unknown) => rule as AlertRule),
      deleteAlert: vi.fn(async () => ({})),
      askPermission: vi.fn(async () => void calls.push('askPermission')),
      ...api,
    },
    refresh: vi.fn(async () => void calls.push('refresh')),
    toast: (text) => void toasts.push(text),
  };
  return { g: createAlertGestures(deps), deps, previews, toasts, calls };
}

describe('alert gestures', () => {
  it('right-click away from a line offers an alert at the rounded price and creates it, then asks permission', async () => {
    const { g, deps, calls } = gestures([]);
    const item = g.menuAt(1000 - 0.0101987 * 10_000);
    expect(item).toEqual({ kind: 'create', price: 0.0102, text: 'Alert at 0.01020' });
    await g.run(item!);
    expect(deps.api.createAlert).toHaveBeenCalledWith({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102, direction: 'up', repeat: false } });
    expect(calls).toEqual(['askPermission', 'refresh']);
  });

  it('right-click on a line offers to remove it and deletes it', async () => {
    const { g, deps } = gestures([price('a', 'HUMAUSDT_PERP', 0.0102)]);
    const item = g.menuAt(898 + 3);
    expect(item).toEqual({ kind: 'remove', id: 'a', text: 'Remove alert' });
    await g.run(item!);
    expect(deps.api.deleteAlert).toHaveBeenCalledWith('a');
  });

  it('a drag moves the line and sends one PUT on release, with the direction against the price then', async () => {
    const rules = [price('a', 'HUMAUSDT_PERP', 0.0102)];
    const { g, deps, previews } = gestures(rules);
    expect(g.near(899)).toBe(true);
    expect(g.near(910)).toBe(false);
    expect(g.down(899)).toBe(true);
    g.move(905);
    g.move(910);
    expect(previews.get('a')).toBe(0.009);
    expect(deps.api.updateAlert).not.toHaveBeenCalled();
    await g.up();
    expect(deps.api.updateAlert).toHaveBeenCalledTimes(1);
    expect(deps.api.updateAlert).toHaveBeenCalledWith('a', expect.objectContaining({ id: 'a', params: { level: 0.009, direction: 'down', repeat: false } }));
    expect(previews.has('a')).toBe(false);
    expect(g.dragging()).toBe(false);
  });

  it('a drag whose pane loads another coin before the release sends nothing', async () => {
    const { g, deps, previews } = gestures([price('a', 'HUMAUSDT_PERP', 0.0102)]);
    g.down(899);
    g.move(910);
    deps.symbol = () => 'BTCUSDT_PERP';
    await g.up();
    expect(deps.api.updateAlert).not.toHaveBeenCalled();
    expect(previews.has('a')).toBe(false);
  });

  it('a press away from every line is not a drag; a release without a move sends nothing', async () => {
    const { g, deps } = gestures([price('a', 'HUMAUSDT_PERP', 0.0102)]);
    expect(g.down(950)).toBe(false);
    expect(g.down(898)).toBe(true);
    await g.up();
    expect(deps.api.updateAlert).not.toHaveBeenCalled();
  });

  it('a refused PUT puts the line back and says why', async () => {
    const { g, previews, toasts } = gestures([price('a', 'HUMAUSDT_PERP', 0.0102)], { updateAlert: vi.fn(async () => Promise.reject(new ApiError('Level: a price above 0', 400))) });
    g.down(898);
    g.move(910);
    await g.up();
    expect(previews.has('a')).toBe(false);
    expect(toasts).toEqual(['Alert not moved: Level: a price above 0']);
  });

  it('a failed create says why', async () => {
    const { g, toasts } = gestures([], { createAlert: vi.fn(async () => Promise.reject(new ApiError('200 alerts at most', 400))) });
    await g.run(g.menuAt(900)!);
    expect(toasts).toEqual(['Alert not created: 200 alerts at most']);
  });
});
