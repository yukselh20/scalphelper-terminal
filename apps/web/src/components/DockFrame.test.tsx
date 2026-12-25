import { activeLayout, defaultWorkspaceFile, type WorkspaceFile } from '@scalphelper/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DockHandle, DockPanelSpec, DockPlacement } from '../lib/dockPort';
import { defaultPlacements } from '../lib/dockModel';
import { createTabsStore } from '../stores/tabsStore';
import { DockFrame } from './DockFrame';

// The real dock library is checked in dockPort.test.tsx; here a fake handle records what the frame asks of it.
const fake = vi.hoisted(() => ({
  ids: [] as string[],
  fromJSONResult: true,
  idsAfterFromJSON: null as string[] | null,
  calls: [] as string[],
  applied: [] as unknown[],
  added: [] as unknown[],
  removed: [] as string[],
  revealed: [] as string[],
  changeListeners: [] as (() => void)[],
  closeListeners: [] as ((id: string) => void)[],
  panels: [] as { id: string; title: string; closable: boolean }[],
}));

vi.mock('../lib/dockPort', async () => {
  const React = await import('react');
  return {
  DockView: (props: { panels: DockPanelSpec[]; render(id: string): unknown; onReady(handle: DockHandle): void }) => {
    fake.panels = props.panels;
    React.useEffect(() => {
      const handle: DockHandle = {
        toJSON: () => ({ grid: 'saved', ids: [...fake.ids] }),
        fromJSON: (saved) => {
          fake.calls.push(`fromJSON ${JSON.stringify(saved)}`);
          if (fake.fromJSONResult && fake.idsAfterFromJSON) fake.ids = [...fake.idsAfterFromJSON];
          return fake.fromJSONResult;
        },
        apply: (placements: DockPlacement[]) => {
          fake.calls.push('apply');
          fake.applied.push(placements);
          fake.ids = placements.map((p) => p.id);
          for (const l of fake.changeListeners) l();
        },
        panelIds: () => [...fake.ids],
        addPanel: (placement) => {
          fake.added.push(placement);
          fake.ids.push(placement.id);
        },
        removePanel: (id) => {
          fake.removed.push(id);
          fake.ids = fake.ids.filter((x) => x !== id);
        },
        reveal: (id) => void fake.revealed.push(id),
        onChange: (l) => void fake.changeListeners.push(l),
        onPanelClosed: (l) => void fake.closeListeners.push(l),
      };
      props.onReady(handle);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement('div', { 'data-testid': 'dock' }, props.panels.map((p) => React.createElement('section', { key: p.id, 'data-panel': p.id }, props.render(p.id) as never)));
  },
  };
});

beforeEach(() => {
  Object.assign(fake, { ids: [], fromJSONResult: true, idsAfterFromJSON: null, calls: [], applied: [], added: [], removed: [], revealed: [], changeListeners: [], closeListeners: [], panels: [] });
});
afterEach(cleanup);

function ids() {
  let n = 0;
  return () => `id${++n}`;
}
function setup(file: WorkspaceFile) {
  const onChange = vi.fn();
  const store = createTabsStore({ onChange });
  store.getState().hydrate(file);
  render(<DockFrame store={store} renderPanel={(panel) => <p>{panel.kind} content</p>} />);
  return { store, onChange, state: () => activeLayout(store.getState().file).state };
}
const withDock = (file: WorkspaceFile, dock: unknown): WorkspaceFile => ({ ...file, layouts: file.layouts.map((l) => ({ ...l, state: { ...l.state, dock } })) });

describe('DockFrame', () => {
  it('builds the default arrangement when nothing is saved, and saves it', () => {
    const file = defaultWorkspaceFile(ids());
    const { state } = setup(file);
    expect(fake.calls).toEqual(['apply']);
    expect(fake.applied[0]).toEqual(defaultPlacements(state().panels));
    expect(state().dock).toEqual({ grid: 'saved', ids: fake.ids });
  });

  it('restores a saved arrangement', () => {
    const file = defaultWorkspaceFile(ids());
    const panelIds = activeLayout(file).state.panels.map((p) => p.id);
    fake.idsAfterFromJSON = panelIds;
    setup(withDock(file, { grid: 'mine' }));
    expect(fake.calls).toEqual(['fromJSON {"grid":"mine"}']);
  });

  it('restores a saved arrangement that lacks only the Alerts panel, and adds that within Market Overview', () => {
    const file = defaultWorkspaceFile(ids());
    fake.idsAfterFromJSON = activeLayout(file).state.panels.map((p) => p.id).filter((id) => id !== 'alerts');
    setup(withDock(file, { grid: 'before alerts' }));
    expect(fake.calls).toEqual(['fromJSON {"grid":"before alerts"}']);
    expect(fake.added).toEqual([{ id: 'alerts', beside: { panel: 'marketOverview', direction: 'within' } }]);
  });

  it('falls back to the default when the library refuses the saved arrangement, keeping tabs and lists', () => {
    const file = defaultWorkspaceFile(ids());
    fake.fromJSONResult = false;
    const { store, state } = setup(withDock(file, { grid: 'from an older version' }));
    expect(fake.calls).toEqual(['fromJSON {"grid":"from an older version"}', 'apply']);
    expect(fake.applied[0]).toEqual(defaultPlacements(state().panels));
    expect(state().tabs).toBe(activeLayout(file).state.tabs);
    expect(store.getState().file.lists).toBe(file.lists);
    expect(state().reference).toBe(activeLayout(file).state.reference);
  });

  it('falls back to the default when the saved arrangement names a panel the layout does not have', () => {
    const file = defaultWorkspaceFile(ids());
    fake.idsAfterFromJSON = [...activeLayout(file).state.panels.map((p) => p.id), 'ref-deleted'];
    const { state } = setup(withDock(file, { grid: 'hand-edited' }));
    expect(fake.calls).toEqual(['fromJSON {"grid":"hand-edited"}', 'apply']);
    expect(fake.applied[0]).toEqual(defaultPlacements(state().panels));
    expect(state().tabs).toBe(activeLayout(file).state.tabs);
  });

  it('saves a change the user makes in the dock', () => {
    const { store, onChange } = setup(defaultWorkspaceFile(ids()));
    onChange.mockClear();
    const tabs = store.getState().workspace;
    fake.ids = ['coinTabs', 'lists'];
    act(() => fake.changeListeners.forEach((l) => l()));
    expect(activeLayout(store.getState().file).state.dock).toEqual({ grid: 'saved', ids: ['coinTabs', 'lists'] });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(store.getState().workspace).toBe(tabs);
  });

  it('closes a panel the user closed, and adds and removes panels the store adds and removes', () => {
    const { store, state } = setup(defaultWorkspaceFile(ids()));
    act(() => fake.closeListeners.forEach((l) => l('news')));
    expect(state().panels.some((p) => p.kind === 'news')).toBe(false);
    act(() => store.getState().restorePanel('news'));
    expect(fake.added).toEqual([{ id: 'news', beside: { panel: 'marketOverview', direction: 'below' } }]);
    act(() => store.getState().addReferencePanel());
    const second = state().reference[1]!.panelId;
    expect(fake.added.at(-1)).toEqual({ id: second, beside: { panel: state().reference[0]!.panelId, direction: 'within' } });
    act(() => store.getState().closePanel(second));
    expect(fake.removed).toEqual([second]);
  });

  it('puts back a panel that cannot be closed if the dock lost it', () => {
    setup(defaultWorkspaceFile(ids()));
    fake.ids = fake.ids.filter((id) => id !== 'coinTabs');
    act(() => fake.closeListeners.forEach((l) => l('coinTabs')));
    expect(fake.added).toEqual([{ id: 'coinTabs' }]);
  });

  it('brings a panel to the front each time the reveal request changes, after adding it if it was closed', () => {
    const onChange = vi.fn();
    const store = createTabsStore({ onChange });
    store.getState().hydrate(defaultWorkspaceFile(ids()));
    const frame = (seq: number) => <DockFrame store={store} renderPanel={(panel) => <p>{panel.kind} content</p>} reveal={{ panelId: 'alerts', seq }} />;
    const { rerender } = render(frame(0));
    fake.revealed = [];
    act(() => store.getState().closePanel('alerts'));
    act(() => {
      store.getState().restorePanel('alerts');
      rerender(frame(1));
    });
    expect(fake.added.at(-1)).toEqual({ id: 'alerts', beside: { panel: 'marketOverview', direction: 'within' } });
    expect(fake.revealed).toEqual(['alerts']);
    rerender(frame(2));
    expect(fake.revealed).toEqual(['alerts', 'alerts']);
  });

  it('gives each panel its title and closability, and renders its content', () => {
    setup(defaultWorkspaceFile(ids()));
    expect(fake.panels.map((p) => [p.title, p.closable])).toEqual([
      ['Charts', false],
      ['Lists', false],
      ['Market Overview', true],
      ['News', true],
      ['Reference', true],
      ['Alerts', true], ['Journal', true],
    ]);
    expect(screen.getByText('coinTabs content')).toBeTruthy();
  });
});

describe('DockFrame and an import', () => {
  it('restores the imported arrangement even when the layout id stays the same', () => {
    const file = defaultWorkspaceFile(ids());
    const { store } = setup(file);
    fake.calls = [];
    fake.idsAfterFromJSON = activeLayout(file).state.panels.map((p) => p.id);
    act(() => store.getState().replaceFile(withDock(file, { grid: 'imported' })));
    expect(fake.calls).toEqual(['fromJSON {"grid":"imported"}']);
  });
});

describe('DockFrame and a conflict', () => {
  it('restores the saved arrangement when the store is hydrated with another window\'s file on the same layout', () => {
    const file = defaultWorkspaceFile(ids());
    const { store, onChange } = setup(withDock(file, { grid: 'mine' }));
    fake.calls = [];
    onChange.mockClear();
    fake.idsAfterFromJSON = activeLayout(file).state.panels.map((p) => p.id);
    act(() => store.getState().hydrate({ ...withDock(file, { grid: 'other window' }), rev: 7 }));
    expect(fake.calls).toEqual(['fromJSON {"grid":"other window"}']);
    expect(onChange).not.toHaveBeenCalled();
  });
});
