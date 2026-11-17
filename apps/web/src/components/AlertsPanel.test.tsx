import { defaultSetupRules, defaultWorkspaceFile, type AlertEntry, type AlertRule, type SymbolInfo } from '@scalphelper/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../lib/api';
import { createAlertsStore } from '../stores/alertsStore';
import { createTabsStore } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { AlertsPanel, type AlertsActions } from './AlertsPanel';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 5, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const FIRED_AT = new Date(2026, 10, 17, 14, 32).getTime();

const RULES: AlertRule[] = [
  ...defaultSetupRules(0),
  { id: 'p1', kind: 'price', name: 'Price', enabled: true, scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102, direction: 'up', repeat: false }, cooldownMs: 3_600_000, createdAt: 0 },
  { id: 'p2', kind: 'price', name: 'Price', enabled: false, firedAt: FIRED_AT, scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.009, direction: 'down', repeat: false }, cooldownMs: 3_600_000, createdAt: 0 },
  { id: 'o1', kind: 'oiChange', name: 'OI change', enabled: true, scope: { kind: 'list', listId: 'signals' }, params: { windowMin: 15, thresholdPct: 5, direction: 'rise' }, cooldownMs: 3_600_000, createdAt: 0 },
  { id: 'f1', kind: 'fundingLevel', name: 'Funding', enabled: true, scope: { kind: 'market', market: 'crypto' }, params: { comparison: 'atOrBelow', per8hPct: -0.05 }, cooldownMs: 3_600_000, createdAt: 0 },
  { id: 'l1', kind: 'lean', name: 'Lean change', enabled: true, scope: { kind: 'tabs' }, params: {}, cooldownMs: 3_600_000, createdAt: 0 },
];
const entry = (seq: number, patch: Partial<AlertEntry> = {}): AlertEntry => ({ seq, t: FIRED_AT, ruleId: 'p1', ruleName: 'Price', kind: 'price', symbol: 'HUMAUSDT_PERP', title: `Alert ${seq}`, silent: false, delivered: true, ...patch });

function setup(options: { history?: AlertEntry[]; actions?: Partial<AlertsActions> } = {}) {
  const calls = { getAlerts: 0, history: [] as (number | undefined)[], ack: [] as number[] };
  const store = createAlertsStore({
    api: {
      getAlerts: async () => {
        calls.getAlerts++;
        return { rev: 1, rules: RULES, status: [{ ruleId: 'setupLong', cooldowns: [], shortlist: [{ symbol: 'HUMAUSDT_PERP', conditions: [{ label: 'Top gainer', held: true, text: '#3 of 412 crypto · +38.2 %' }] }] }], notices: [] };
      },
      getAlertHistory: async (before) => {
        calls.history.push(before);
        return before === undefined ? (options.history ?? []) : [entry(1)];
      },
      ackAlerts: async (seq) => void calls.ack.push(seq),
    },
    storage: () => null,
  });
  store.setState({ rules: RULES, rev: 1, status: [{ ruleId: 'setupLong', cooldowns: [], shortlist: [{ symbol: 'HUMAUSDT_PERP', conditions: [{ label: 'Top gainer', held: true, text: '#3 of 412 crypto · +38.2 %' }] }] }] });
  const tabs = createTabsStore({ onChange: () => {} });
  let n = 0;
  tabs.getState().hydrate(defaultWorkspaceFile(() => `w${++n}`));
  useWatchlistStore.getState().setSymbols([sym('HUMAUSDT_PERP'), sym('BTCUSDT_PERP')]);
  const actions: AlertsActions = {
    createAlert: vi.fn(async (rule) => ({ ...(rule as AlertRule), id: 'new' })),
    updateAlert: vi.fn(async (id, rule) => ({ ...(rule as AlertRule), id })),
    deleteAlert: vi.fn(async () => ({})),
    importAlerts: vi.fn(async () => ({ added: [], replaced: [], refused: [] })),
    askPermission: vi.fn(async () => {}),
    open: vi.fn(),
    ...options.actions,
  };
  render(<AlertsPanel store={store} tabs={tabs} actions={actions} />);
  return { store, tabs, actions, calls };
}
const rowOf = (id: string) => document.querySelector(`[data-rule="${id}"]`) as HTMLElement;

describe('AlertsPanel', () => {
  it('lists the rules with their scope', () => {
    setup();
    expect(within(rowOf('setupLong')).getByText('Crypto')).toBeTruthy();
    expect(within(rowOf('p1')).getByText('HUMAUSDT')).toBeTruthy();
    expect(within(rowOf('o1')).getByText('Signals')).toBeTruthy();
    expect(within(rowOf('l1')).getByText('Open tabs')).toBeTruthy();
    expect(within(rowOf('p1')).getByText('↑ 0.01020 · one-shot')).toBeTruthy();
    expect(within(rowOf('setupLong')).getByText('top 10 · vol #30 / $50.0M · 4h div · cd 4h')).toBeTruthy();
  });

  it('setup rules cannot be deleted; others can', () => {
    setup();
    expect(within(rowOf('setupLong')).queryByRole('button', { name: /Delete/ })).toBeNull();
    expect(within(rowOf('p1')).getByRole('button', { name: 'Delete Price' })).toBeTruthy();
  });

  it('a fired one-shot is greyed with its time', () => {
    setup();
    expect(rowOf('p2').className).toContain('fired');
    expect(within(rowOf('p2')).getByText('fired 14:32')).toBeTruthy();
  });

  it('the toggle sends the rule with enabled switched; switching a setup rule on asks for permission first', async () => {
    const { actions } = setup();
    await userEvent.click(within(rowOf('p1')).getByRole('checkbox'));
    expect(actions.updateAlert).toHaveBeenCalledWith('p1', expect.objectContaining({ id: 'p1', enabled: false }));
    await userEvent.click(within(rowOf('setupShort')).getByRole('checkbox'));
    expect(actions.askPermission).toHaveBeenCalledTimes(1);
    expect(actions.updateAlert).toHaveBeenCalledWith('setupShort', expect.objectContaining({ enabled: true }));
  });

  it('the short list expands and is read again every 5 s only while open', async () => {
    vi.useFakeTimers();
    const { calls } = setup();
    act(() => within(rowOf('setupLong')).getByRole('button', { name: /short list 1/ }).click());
    expect(screen.getByText('#3 of 412 crypto · +38.2 %')).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(calls.getAlerts).toBe(2);
    act(() => within(rowOf('setupLong')).getByRole('button', { name: /short list 1/ }).click());
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
    expect(calls.getAlerts).toBe(2);
  });

  it('notes that browser notifications are blocked', () => {
    const { store } = setup();
    act(() => store.getState().setPermission('denied'));
    expect(screen.getByText('browser notifications blocked')).toBeTruthy();
  });

  it('history: newest first, older pages on demand, a click opens the coin and acknowledges', async () => {
    const history = Array.from({ length: 100 }, (_, i) => entry(101 - i));
    const { actions, calls } = setup({ history });
    await act(async () => {});
    expect(calls.history).toEqual([undefined]);
    const items = document.querySelectorAll('.alert-history-item');
    expect(items).toHaveLength(100);
    await userEvent.click(screen.getByRole('button', { name: 'Older' }));
    expect(calls.history).toEqual([undefined, 2]);
    await userEvent.click(screen.getByRole('button', { name: /Alert 50/ }));
    expect(actions.open).toHaveBeenCalledWith('HUMAUSDT_PERP');
    expect(calls.ack).toEqual([50]);
  });

  it('each history row shows its coin as a link that opens it', async () => {
    const { actions, calls } = setup({ history: [entry(3, { symbol: 'BTCUSDT_PERP', title: 'Funding 0.010 % / 8h · at or above 0.010 % / 8h' })] });
    await act(async () => {});
    const link = within(document.querySelector('.alert-history-item') as HTMLElement).getByRole('link', { name: 'BTCUSDT' });
    await userEvent.click(link);
    expect(actions.open).toHaveBeenCalledWith('BTCUSDT_PERP');
    expect(calls.ack).toEqual([3]);
  });

  it('a setup entry expands to its conditions', async () => {
    const conditions = [{ label: 'Daily green', held: true, text: '0.01020 above open 0.00810 (+25.9 %)' }];
    setup({ history: [entry(3, { kind: 'setup', title: 'Long setup · HUMAUSDT', conditions })] });
    await act(async () => {});
    await userEvent.click(screen.getByRole('button', { name: 'Show conditions of Long setup · HUMAUSDT' }));
    expect(screen.getByText('✓ Daily green 0.01020 above open 0.00810 (+25.9 %)')).toBeTruthy();
  });

  it('a coin in the short list opens in the active tab on a click', async () => {
    const { actions } = setup();
    await userEvent.click(within(rowOf('setupLong')).getByRole('button', { name: /short list 1/ }));
    await userEvent.click(within(rowOf('setupLong')).getByRole('button', { name: 'HUMAUSDT' }));
    expect(actions.open).toHaveBeenCalledWith('HUMAUSDT_PERP');
  });

  it("a coin rule's scope opens its coin on a click", async () => {
    const { actions } = setup();
    await userEvent.click(within(rowOf('p1')).getByRole('button', { name: 'HUMAUSDT' }));
    expect(actions.open).toHaveBeenCalledWith('HUMAUSDT_PERP');
    expect(within(rowOf('o1')).queryByRole('button', { name: 'Signals' })).toBeNull();
  });

  it('a setup entry shows a one-line summary; the ▸ still opens all five conditions', async () => {
    const conditions = [
      { label: 'Top gainer', held: true, text: '#2 of 412 crypto · +95.8 %' },
      { label: 'Volume', held: true, text: '#7 of 412 · $210.4M' },
      { label: 'Daily green', held: true, text: '0.01020 above open 0.00810 (+25.9 %)' },
      { label: 'Shorts majority', held: true, text: '47.8 % long · 7d p20 49.1 · funding −0.010 % / 8h' },
      { label: 'Divergence 4h', held: true, text: 'RSI Bull, confirmed 2 bars ago' },
    ];
    setup({ history: [entry(3, { kind: 'setup', ruleName: 'Long setup', symbol: 'BREVUSDT_PERP', title: 'Long setup · BREVUSDT', conditions })] });
    await act(async () => {});
    expect(screen.getByText('Long setup · BREVUSDT · +95.8 % · #7 vol · 47.8 % long · RSI div 4h')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Show conditions of Long setup · BREVUSDT' }));
    expect(document.querySelectorAll('.alert-conditions li')).toHaveLength(5);
  });

  it('import shows what was added, replaced and refused', async () => {
    const { actions } = setup({ actions: { importAlerts: vi.fn(async () => ({ added: ['a', 'b', 'c', 'd'], replaced: ['x', 'y'], refused: [{ error: "unknown list 'x'" }] })) } });
    const input = screen.getByLabelText('Import alerts file') as HTMLInputElement;
    const file = new File([JSON.stringify({ format: 'scalphelper-alerts', version: 1, rules: [] })], 'alerts.json', { type: 'application/json' });
    await act(async () => void fireEvent.change(input, { target: { files: [file] } }));
    await act(async () => {});
    expect(actions.importAlerts).toHaveBeenCalled();
    expect(screen.getByText("4 added, 2 replaced, 1 refused: unknown list 'x'")).toBeTruthy();
  });

  it('says nothing of buying or selling', () => {
    setup();
    expect(document.body.textContent).not.toMatch(/buy|sell/i);
  });
});

describe('AlertForm', () => {
  const openForm = () => userEvent.click(screen.getByRole('button', { name: '+ New' }));

  it('refuses an OI window of 61 minutes with the range, without asking the server', async () => {
    const { actions } = setup();
    await openForm();
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'oiChange');
    const field = screen.getByLabelText('Window (minutes)');
    await userEvent.clear(field);
    await userEvent.type(field, '61');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('Window (minutes): 5 to 60');
    expect(actions.createAlert).not.toHaveBeenCalled();
  });

  it('save asks for notification permission once, then creates the rule with the default scope', async () => {
    const { actions } = setup();
    await openForm();
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'fundingLevel');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(actions.askPermission).toHaveBeenCalledTimes(1);
    expect(actions.createAlert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'fundingLevel', scope: { kind: 'market', market: 'crypto' }, params: { comparison: 'atOrBelow', per8hPct: -0.05 } }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("shows the server's error text", async () => {
    setup({ actions: { createAlert: vi.fn(async () => Promise.reject(new ApiError('200 alerts at most', 400))) } });
    await openForm();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert').textContent).toBe('200 alerts at most');
  });

  it.each([
    ['90', 'down'],
    ['110', 'up'],
  ])('a price alert at %s against a price of 100 crosses %s', async (level, direction) => {
    const { actions } = setup();
    const row = (id: string) => ({ id, price: 100, chgPct: 0, volUsd: 1e8, fundingRate: 0.01, nextFundingTime: null, oiUsd: null, oiChgPct: null });
    act(() => useWatchlistStore.getState().applyBatch(true, [row('HUMAUSDT_PERP'), row('BTCUSDT_PERP')]));
    await openForm();
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'price');
    const field = screen.getByLabelText('Level');
    await userEvent.clear(field);
    await userEvent.type(field, level);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(actions.createAlert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'price', params: { level: Number(level), direction, repeat: false } }));
  });

  it('funding trend: "Require volume rising" is a form option and shows in the rule summary', async () => {
    const { actions, store } = setup();
    await openForm();
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'fundingTrend');
    expect((screen.getByLabelText('Require volume rising') as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByLabelText('Require volume rising'));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(actions.createAlert).toHaveBeenCalledWith(expect.objectContaining({ kind: 'fundingTrend', params: expect.objectContaining({ requireVolume: true }) }));
    const trend: AlertRule = { id: 't1', kind: 'fundingTrend', name: 'Funding trend', enabled: true, scope: { kind: 'market', market: 'crypto' }, params: { direction: 'falling', window: 30, minMove: 0.05, stepShare: 60, maxStep: 50, requireVolume: true }, cooldownMs: 3_600_000, createdAt: 0 };
    act(() => store.setState({ rules: [...RULES, trend] }));
    expect(within(rowOf('t1')).getByText('falling · 30m · ≥ 0.05 % / 8h · volume rising · cd 1h')).toBeTruthy();
  });

  it('a direction the user picks is kept', async () => {
    const { actions } = setup();
    const row = (id: string) => ({ id, price: 100, chgPct: 0, volUsd: 1e8, fundingRate: 0.01, nextFundingTime: null, oiUsd: null, oiChgPct: null });
    act(() => useWatchlistStore.getState().applyBatch(true, [row('HUMAUSDT_PERP'), row('BTCUSDT_PERP')]));
    await openForm();
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'price');
    await userEvent.clear(screen.getByLabelText('Level'));
    await userEvent.type(screen.getByLabelText('Level'), '90');
    await userEvent.selectOptions(screen.getByLabelText('Direction'), 'up');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(actions.createAlert).toHaveBeenCalledWith(expect.objectContaining({ params: { level: 90, direction: 'up', repeat: false } }));
  });

  it('edits a rule with its values', async () => {
    const { actions } = setup();
    await userEvent.click(within(rowOf('o1')).getByRole('button', { name: 'Edit OI change' }));
    expect((screen.getByLabelText('Threshold (%)') as HTMLInputElement).value).toBe('5');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(actions.updateAlert).toHaveBeenCalledWith('o1', expect.objectContaining({ kind: 'oiChange', scope: { kind: 'list', listId: 'signals' } }));
  });
});
