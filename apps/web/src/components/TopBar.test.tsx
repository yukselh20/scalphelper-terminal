import { defaultWorkspaceFile } from '@scalphelper/shared';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
    expect(screen.getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Reference chart', 'Market Overview', 'News', 'Alerts', 'Journal']);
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

  it('offers Alerts again once closed, and the bell opens it', async () => {
    const store = createTabsStore({ onChange: () => {} });
    let n = 0;
    store.getState().hydrate(defaultWorkspaceFile(() => `id${++n}`));
    const onOpenAlerts = vi.fn();
    render(<TopBar store={store} onOpenAlerts={onOpenAlerts} />);
    await openMenu();
    expect(item('Alerts').disabled).toBe(true);
    await userEvent.keyboard('{Escape}');
    act(() => store.getState().closePanel('alerts'));
    await openMenu();
    await userEvent.click(item('Alerts'));
    expect(store.getState().file.layouts[0]!.state.panels.some((p) => p.kind === 'alerts')).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Alerts' }));
    expect(onOpenAlerts).toHaveBeenCalledTimes(1);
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

describe('TopBar layouts', () => {
  const layoutMenu = () => userEvent.click(screen.getByRole('button', { name: 'Layout' }));

  it('names the active layout and switches to another', async () => {
    const store = setup();
    const first = store.getState().file.activeLayoutId;
    act(() => void store.getState().saveLayoutAs('Swing'));
    expect(screen.getByRole('button', { name: 'Layout' }).textContent).toContain('Swing');
    await layoutMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Default' }));
    expect(store.getState().file.activeLayoutId).toBe(first);
  });

  it('saves as a new layout through a dialog that shows a bad name', async () => {
    const store = setup();
    await layoutMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Save as…' }));
    const box = within(screen.getByRole('dialog')).getByRole('textbox');
    await userEvent.clear(box);
    await userEvent.type(box, 'Default{Enter}');
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toMatch(/already/);
    await userEvent.clear(box);
    await userEvent.type(box, 'Swing{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(store.getState().file.layouts.map((l) => l.name)).toEqual(['Default', 'Swing']);
  });

  it('renames, and deletes only after asking and never the last layout', async () => {
    const store = setup();
    await layoutMenu();
    expect((screen.getByRole('menuitem', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.keyboard('{Escape}');
    store.getState().saveLayoutAs('Swing');
    await layoutMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const box = within(screen.getByRole('dialog')).getByRole('textbox');
    await userEvent.clear(box);
    await userEvent.type(box, 'Scalp{Enter}');
    expect(store.getState().file.layouts.map((l) => l.name)).toEqual(['Default', 'Scalp']);
    await layoutMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(store.getState().file.layouts.map((l) => l.name)).toEqual(['Default']);
  });
});

describe('TopBar export and import', () => {
  const importFile = (text: string, name = 'saved.json') => userEvent.upload(screen.getByLabelText('Import file'), new File([text], name, { type: 'application/json' }));

  it('downloads the whole file', async () => {
    const store = setup();
    const created: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob) => (created.push(blob), 'blob:x'));
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toMatch(/^scalphelper-workspace-\d{4}-\d{2}-\d{2}\.json$/);
    });
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(click).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await created[0]!.text())).toEqual(store.getState().file);
    click.mockRestore();
  });

  it('refuses a bad file, saying why, and changes nothing', async () => {
    const store = setup();
    const replace = vi.spyOn(store.getState(), 'replaceFile');
    const before = store.getState().file;
    await importFile('not json at all');
    expect(within(await screen.findByRole('dialog')).getByText(/Not a JSON file/)).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    expect(store.getState().file).toBe(before);
  });

  it('replaces the workspace after confirming, keeping the current rev', async () => {
    const store = setup();
    store.getState().setRev(12);
    let n = 0;
    const other = defaultWorkspaceFile(() => `x${++n}`);
    const incoming = { ...other, rev: 3, layouts: [...other.layouts, { ...other.layouts[0]!, id: 'second', name: 'Second' }], lists: [...other.lists, { id: 'l1', name: 'Mine', symbols: [] }] };
    await importFile(JSON.stringify(incoming), 'backup.json');
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('Replace the whole workspace with backup.json? Layouts: 2, lists: 2.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Replace' }));
    expect(store.getState().file).toEqual({ ...incoming, rev: 12 });
  });
});
