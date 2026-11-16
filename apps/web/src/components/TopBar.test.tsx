import { defaultWorkspaceFile } from '@scalphelper/shared';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { createTabsStore } from '../stores/tabsStore';
import { TopBar } from './TopBar';

afterEach(cleanup);

function setup() {
  const store = createTabsStore({ onChange: () => {} });
  let n = 0;
  store.getState().hydrate(defaultWorkspaceFile(() => `id${++n}`));
  render(<TopBar store={store} />);
  return store;
}
const item = (name: string) => screen.getByRole('menuitem', { name }) as HTMLButtonElement;
const openMenu = () => userEvent.click(screen.getByRole('button', { name: 'Add panel' }));

describe('TopBar', () => {
  it('shows the app name and a + Panel menu', async () => {
    setup();
    expect(screen.getByText('ScalpHelper')).toBeTruthy();
    await openMenu();
    expect(screen.getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Reference chart', 'Market Overview', 'News']);
  });

  it('disables Market Overview and News while they are open, and offers them again once closed', async () => {
    const store = setup();
    await openMenu();
    expect(item('Market Overview').disabled).toBe(true);
    expect(item('News').disabled).toBe(true);
    expect(item('Reference chart').disabled).toBe(false);
    await userEvent.keyboard('{Escape}');
    store.getState().closePanel('news');
    await openMenu();
    expect(item('News').disabled).toBe(false);
    await userEvent.click(item('News'));
    expect(store.getState().file.layouts[0]!.state.panels.some((p) => p.kind === 'news')).toBe(true);
  });

  it('adds reference charts up to three', async () => {
    const store = setup();
    await openMenu();
    await userEvent.click(item('Reference chart'));
    await openMenu();
    await userEvent.click(item('Reference chart'));
    expect(store.getState().file.layouts[0]!.state.reference).toHaveLength(3);
    await openMenu();
    expect(item('Reference chart').disabled).toBe(true);
  });
});
