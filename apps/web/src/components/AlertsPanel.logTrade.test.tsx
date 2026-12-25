import { defaultWorkspaceFile, type AlertEntry } from '@scalphelper/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { createAlertsStore } from '../stores/alertsStore';
import { createTabsStore } from '../stores/tabsStore';
import { AlertsPanel, type AlertsActions } from './AlertsPanel';

afterEach(cleanup);

it('logs a trade on the active coin, or from a fired alert with its seq', async () => {
  const entry: AlertEntry = { seq: 7, t: 0, ruleId: 'r', ruleName: 'Price', kind: 'price', symbol: 'HUMAUSDT_PERP', title: 'HUMA crossed', silent: false, delivered: true };
  const store = createAlertsStore({ api: { getAlerts: async () => ({ rev: 1, rules: [], status: [], notices: [] }), getAlertHistory: async () => [entry], ackAlerts: async () => {} }, storage: () => null });
  const tabs = createTabsStore({ onChange: () => {} });
  let n = 0;
  tabs.getState().hydrate(defaultWorkspaceFile(() => `w${++n}`));
  const logTrade = vi.fn();
  render(<AlertsPanel store={store} tabs={tabs} actions={{ logTrade, open: vi.fn() } as unknown as AlertsActions} />);
  await userEvent.click(screen.getByRole('button', { name: 'Log trade' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Log a trade from HUMA crossed' }));
  expect(logTrade.mock.calls).toEqual([['BTCUSDT_PERP'], ['HUMAUSDT_PERP', 7]]);
});
