import { activeLayout, type PanelRecord } from '@scalphelper/shared';
import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useStore, type StoreApi } from 'zustand';
import { arrangementMatches, defaultPlacements, onlyNewPanelsMissing, panelTitle } from '../lib/dockModel';
import { DockView, type DockHandle, type DockPanelSpec } from '../lib/dockPort';
import type { TabsState } from '../stores/tabsStore';

interface Props {
  store: StoreApi<TabsState>;
  renderPanel(panel: PanelRecord): ReactNode;
  /** Brings a panel to the front each time `seq` changes (the alert bell opens the Alerts panel). */
  reveal?: { panelId: string; seq: number };
}

const FIXED = new Set<PanelRecord['kind']>(['coinTabs', 'lists']);

/**
 * The movable frame. The store decides which panels exist; the dock decides where they are and
 * reports every move back as the layout's `dock`, which the next load restores.
 */
export function DockFrame({ store, renderPanel, reveal }: Props) {
  const layoutId = useStore(store, (s) => s.file.activeLayoutId);
  const panels = useStore(store, (s) => activeLayout(s.file).state.panels);
  const replacements = useStore(store, (s) => s.replacements);
  const syncedReplacementsRef = useRef(replacements);
  const handleRef = useRef<DockHandle | null>(null);
  // The panels the dock was last brought in line with.
  const syncedRef = useRef<PanelRecord[]>([]);
  const syncedLayoutRef = useRef<string | null>(null);

  const state = () => activeLayout(store.getState().file).state;
  const placementFor = (id: string, all: PanelRecord[]) => defaultPlacements(all).find((p) => p.id === id);

  /** Restores the layout's saved arrangement, or builds the default one. */
  const restore = useCallback(() => {
    const handle = handleRef.current;
    if (!handle) return;
    const { dock, panels: current } = state();
    const loaded = dock !== null && handle.fromJSON(dock);
    const missing = loaded ? onlyNewPanelsMissing(current, handle.panelIds()) : null;
    const restored = loaded && (missing !== null || arrangementMatches(current, handle.panelIds()));
    if (!restored) handle.apply(defaultPlacements(current));
    else if (missing !== null) {
      for (const id of missing) {
        const placement = placementFor(id, current);
        if (placement) handle.addPanel(placement);
      }
    }
    syncedRef.current = current;
    syncedLayoutRef.current = store.getState().file.activeLayoutId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  /** Adds and removes what the store added and removed since the last sync. */
  const follow = useCallback(() => {
    const handle = handleRef.current;
    if (!handle) return;
    const current = state().panels;
    const before = new Set(syncedRef.current.map((p) => p.id));
    const now = new Set(current.map((p) => p.id));
    syncedRef.current = current;
    for (const id of before) if (!now.has(id)) handle.removePanel(id);
    for (const panel of current) {
      if (before.has(panel.id)) continue;
      const placement = placementFor(panel.id, current);
      if (placement) handle.addPanel(placement);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  const onReady = useCallback(
    (handle: DockHandle) => {
      handleRef.current = handle;
      handle.onChange(() => store.getState().setDock(handle.toJSON()));
      handle.onPanelClosed((id) => {
        store.getState().closePanel(id);
        // The dock already lost it: the store's removal needs no echo.
        const current = state().panels;
        syncedRef.current = current;
        // The coin tabs and the lists cannot be closed: if the dock lost one anyway, it goes back.
        if (current.some((p) => p.id === id) && !handle.panelIds().includes(id)) {
          const placement = placementFor(id, current);
          if (placement) handle.addPanel(placement);
        }
      });
      restore();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, restore],
  );

  useEffect(() => {
    if (!handleRef.current) return;
    // An import, or the saved file after a conflict, brings its own arrangement, even for a layout
    // id the dock already shows.
    if (syncedLayoutRef.current !== layoutId || syncedReplacementsRef.current !== replacements) {
      syncedReplacementsRef.current = replacements;
      restore();
    } else if (syncedRef.current !== panels) follow();
  }, [layoutId, panels, replacements, restore, follow]);

  // After the effect above, so a panel restored in the same change is in the dock already.
  const revealSeq = reveal?.seq;
  const revealId = reveal?.panelId;
  useEffect(() => {
    if (revealSeq !== undefined && revealId !== undefined) handleRef.current?.reveal(revealId);
  }, [revealSeq, revealId]);

  const specs = useMemo<DockPanelSpec[]>(() => panels.map((p) => ({ id: p.id, title: panelTitle(p), closable: !FIXED.has(p.kind) })), [panels]);
  const render = useCallback(
    (panelId: string) => {
      const panel = activeLayout(store.getState().file).state.panels.find((p) => p.id === panelId);
      return panel ? renderPanel(panel) : null;
    },
    [store, renderPanel],
  );

  return <DockView panels={specs} render={render} onReady={onReady} />;
}
