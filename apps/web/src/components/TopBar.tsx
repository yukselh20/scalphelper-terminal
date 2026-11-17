import { activeLayout, type Layout, type WorkspaceFile } from '@scalphelper/shared';
import { useRef, useState } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { exportFileName, exportText, readImport } from '../lib/exportImport';
import { alertsStore } from '../stores/alertsStore';
import type { TabsState } from '../stores/tabsStore';
import { AlertBell } from './AlertBell';
import { ConfirmDialog, PromptDialog } from './Dialogs';
import { Menu } from './Menu';

const MAX_REFERENCE = 3;
const LAYOUT_PREFIX = 'layout:';

type Asking =
  | { kind: 'saveAs' }
  | { kind: 'rename'; layout: Layout }
  | { kind: 'delete'; layout: Layout }
  | { kind: 'importError'; name: string; error: string }
  | { kind: 'import'; name: string; file: WorkspaceFile };

/** The app name, the layout switcher, "+ Panel", Export and Import. */
export function TopBar({ store, onOpenAlerts }: { store: StoreApi<TabsState>; onOpenAlerts?: () => void }) {
  const layouts = useStore(store, (s) => s.file.layouts);
  const active = useStore(store, (s) => activeLayout(s.file));
  const panels = active.state.panels;
  const [asking, setAsking] = useState<Asking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const actions = () => store.getState();

  const ask = (next: Asking | null) => {
    setError(null);
    setAsking(next);
  };
  const named = (fn: (name: string) => string | null) => (name: string) => {
    const problem = fn(name);
    if (problem) setError(problem);
    else ask(null);
  };

  const has = (kind: string) => panels.some((p) => p.kind === kind);
  const references = panels.filter((p) => p.kind === 'reference').length;
  const panelItems = [
    { id: 'reference', label: 'Reference chart', disabled: references >= MAX_REFERENCE },
    { id: 'marketOverview', label: 'Market Overview', disabled: has('marketOverview') },
    { id: 'news', label: 'News', disabled: has('news') },
  ];
  const onPanel = (id: string) => {
    if (id === 'reference') actions().addReferencePanel();
    else if (id === 'marketOverview' || id === 'news') actions().restorePanel(id);
  };

  const layoutItems = [
    ...layouts.map((l) => ({ id: LAYOUT_PREFIX + l.id, label: l.name })),
    { id: 'saveAs', label: 'Save as…' },
    { id: 'rename', label: 'Rename…' },
    { id: 'delete', label: 'Delete', disabled: layouts.length <= 1 },
  ];
  const onLayout = (id: string) => {
    if (id.startsWith(LAYOUT_PREFIX)) actions().activateLayout(id.slice(LAYOUT_PREFIX.length));
    else if (id === 'saveAs') ask({ kind: 'saveAs' });
    else if (id === 'rename') ask({ kind: 'rename', layout: active });
    else if (id === 'delete') ask({ kind: 'delete', layout: active });
  };

  const exportFile = () => {
    const blob = new Blob([exportText(actions().file)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = exportFileName(new Date());
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const importFile = async (picked: File | undefined) => {
    if (!picked) return;
    const read = readImport(await picked.text());
    if (read.ok) ask({ kind: 'import', name: picked.name, file: read.file });
    else ask({ kind: 'importError', name: picked.name, error: read.error });
  };

  return (
    <header className="topbar">
      <span className="topbar-name">ScalpHelper</span>
      <Menu label={`Layout: ${active.name} ▾`} ariaLabel="Layout" items={layoutItems} activeId={LAYOUT_PREFIX + active.id} onPick={onLayout} />
      <Menu label="+ Panel" ariaLabel="Add panel" items={panelItems} onPick={onPanel} />
      <button type="button" className="menu-button" onClick={exportFile}>
        Export
      </button>
      <button type="button" className="menu-button" onClick={() => fileInputRef.current?.click()}>
        Import
      </button>
      <AlertBell store={alertsStore} onOpen={onOpenAlerts} />
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        aria-label="Import file"
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          // The same file can be picked again later.
          e.target.value = '';
          void importFile(picked);
        }}
      />

      {asking?.kind === 'saveAs' && (
        <PromptDialog title="Save layout as" initial={`${active.name} copy`} error={error} onSubmit={named((name) => actions().saveLayoutAs(name))} onClose={() => ask(null)} />
      )}
      {asking?.kind === 'rename' && (
        <PromptDialog
          title={`Rename ${asking.layout.name}`}
          initial={asking.layout.name}
          error={error}
          onSubmit={named((name) => actions().renameLayout(asking.layout.id, name))}
          onClose={() => ask(null)}
        />
      )}
      {asking?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete ${asking.layout.name}?`}
          body="Its panels, coin tabs and reference charts are removed. Lists are kept."
          confirmLabel="Delete"
          onConfirm={() => {
            actions().deleteLayout(asking.layout.id);
            ask(null);
          }}
          onClose={() => ask(null)}
        />
      )}
      {asking?.kind === 'importError' && (
        <ConfirmDialog title="Import failed" body={`${asking.name} was not imported: ${asking.error}. Nothing was changed.`} confirmLabel="OK" onConfirm={() => ask(null)} onClose={() => ask(null)} />
      )}
      {asking?.kind === 'import' && (
        <ConfirmDialog
          title="Import workspace"
          body={`Replace the whole workspace with ${asking.name}? Layouts: ${asking.file.layouts.length}, lists: ${asking.file.lists.length}.`}
          confirmLabel="Replace"
          onConfirm={() => {
            actions().replaceFile(asking.file);
            ask(null);
          }}
          onClose={() => ask(null)}
        />
      )}
    </header>
  );
}
