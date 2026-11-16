import { activeLayout } from '@scalphelper/shared';
import { useStore, type StoreApi } from 'zustand';
import type { TabsState } from '../stores/tabsStore';
import { Menu } from './Menu';

const MAX_REFERENCE = 3;

/** The app name and the frame's controls. Layouts, Export and Import join it in a later task. */
export function TopBar({ store }: { store: StoreApi<TabsState> }) {
  const panels = useStore(store, (s) => activeLayout(s.file).state.panels);
  const has = (kind: string) => panels.some((p) => p.kind === kind);
  const references = panels.filter((p) => p.kind === 'reference').length;
  const items = [
    { id: 'reference', label: 'Reference chart', disabled: references >= MAX_REFERENCE },
    { id: 'marketOverview', label: 'Market Overview', disabled: has('marketOverview') },
    { id: 'news', label: 'News', disabled: has('news') },
  ];
  const onPick = (id: string) => {
    const actions = store.getState();
    if (id === 'reference') actions.addReferencePanel();
    else if (id === 'marketOverview' || id === 'news') actions.restorePanel(id);
  };
  return (
    <header className="topbar">
      <span className="topbar-name">ScalpHelper</span>
      <Menu label="+ Panel" ariaLabel="Add panel" items={items} onPick={onPick} />
    </header>
  );
}
