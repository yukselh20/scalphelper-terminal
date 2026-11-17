import { activeTab, defaultWorkspaceFile } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { openAlertCoin } from './alertsPage';
import { tabsStore } from './stores/tabsStore';

describe('openAlertCoin (toast, notification and history clicks)', () => {
  it('loads the coin into the active tab, keeping the other tabs', () => {
    let n = 0;
    tabsStore.getState().hydrate(defaultWorkspaceFile(() => `w${++n}`));
    const before = tabsStore.getState().workspace.tabs.map((t) => t.id);
    openAlertCoin('HUMAUSDT_PERP');
    const ws = tabsStore.getState().workspace;
    expect(activeTab(ws).symbolId).toBe('HUMAUSDT_PERP');
    expect(ws.tabs.map((t) => t.id)).toEqual(before);
  });
});
