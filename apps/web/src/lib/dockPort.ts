import { createContext, createElement, useContext, useEffect, useRef, type ReactNode } from 'react';
import {
  DockviewDefaultTab,
  DockviewReact,
  themeDark,
  type DockviewApi,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type SerializedDockview,
} from 'dockview-react';
import 'dockview-react/dist/styles/dockview.css';

// The only file that touches dockview. Everything about which panels exist and where they go by
// default is decided in dockModel and tested there; this maps those decisions onto the library.

export interface DockPanelSpec {
  id: string;
  title: string;
  closable: boolean;
}
export interface DockPlacement {
  id: string;
  beside?: { panel: string; direction: 'right' | 'below' | 'within' };
  widthPx?: number;
  heightRatio?: number;
}
export interface DockHandle {
  toJSON(): unknown;
  /** False when the library refuses the saved arrangement. */
  fromJSON(saved: unknown): boolean;
  /** Clears, then adds panels in order. */
  apply(placements: DockPlacement[]): void;
  panelIds(): string[];
  addPanel(placement: DockPlacement): void;
  removePanel(id: string): void;
  /** Brings the panel to the front of its group. */
  reveal(id: string): void;
  /** Any move, resize, add or close. */
  onChange(listener: () => void): void;
  onPanelClosed(listener: (id: string) => void): void;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Wraps the library's api. `specs` gives the current title and closability of each panel id. */
export function createDockHandle(api: DockviewApi, specs: () => Map<string, DockPanelSpec>): DockHandle {
  const changeListeners: (() => void)[] = [];
  const closeListeners: ((id: string) => void)[] = [];
  // Removals the library reports while we rebuild the arrangement are not the user closing a panel.
  let quiet = 0;
  // The library delivers layout changes in a later microtask, all changes made before it in one
  // batch. A batch that includes our own rebuilding is ours: whoever rebuilt reports it (or, for a
  // restore, it is no change at all). Cleared by a microtask queued after the library's.
  let ownBatch = false;
  let lastQuiet = 0;
  const quietly = <T>(fn: () => T): T => {
    quiet++;
    try {
      return fn();
    } finally {
      quiet--;
      // Only the latest rebuild's microtask clears the mark: it runs after any batch queued so far.
      const mine = ++lastQuiet;
      ownBatch = true;
      queueMicrotask(() => {
        if (lastQuiet === mine) ownBatch = false;
      });
    }
  };

  api.onDidLayoutChange(() => {
    if (quiet > 0 || ownBatch) return;
    for (const listener of changeListeners) listener();
  });
  api.onDidRemovePanel((panel) => {
    if (quiet === 0) for (const listener of closeListeners) listener(panel.id);
  });

  const add = (placement: DockPlacement) => {
    const spec = specs().get(placement.id);
    const ref = placement.beside && api.getPanel(placement.beside.panel) ? placement.beside : undefined;
    const initialHeight = placement.heightRatio !== undefined && api.height > 0 ? Math.round(api.height * placement.heightRatio) : undefined;
    api.addPanel({
      id: placement.id,
      title: spec?.title ?? placement.id,
      component: 'panel',
      tabComponent: spec?.closable === false ? 'fixed' : 'closable',
      inactive: ref?.direction === 'within',
      ...(ref ? { position: { referencePanel: ref.panel, direction: ref.direction } } : {}),
      ...(placement.widthPx !== undefined ? { initialWidth: placement.widthPx } : {}),
      ...(initialHeight !== undefined ? { initialHeight } : {}),
    });
  };

  const notify = () => {
    for (const listener of changeListeners) listener();
  };

  return {
    toJSON: () => api.toJSON(),
    fromJSON(saved) {
      if (!isPlainObject(saved)) return false;
      const ok = quietly(() => {
        try {
          api.fromJSON(saved as unknown as SerializedDockview);
          return true;
        } catch {
          api.clear();
          return false;
        }
      });
      return ok;
    },
    apply(placements) {
      quietly(() => {
        api.clear();
        for (const placement of placements) add(placement);
      });
      notify();
    },
    panelIds: () => api.panels.map((p) => p.id),
    addPanel(placement) {
      if (api.getPanel(placement.id)) return;
      quietly(() => add(placement));
      notify();
    },
    removePanel(id) {
      const panel = api.getPanel(id);
      if (!panel) return;
      quietly(() => api.removePanel(panel));
      notify();
    },
    reveal(id) {
      api.getPanel(id)?.api.setActive();
    },
    onChange: (listener) => void changeListeners.push(listener),
    onPanelClosed: (listener) => void closeListeners.push(listener),
  };
}

// Panel content is rendered by the library through portals; a context carries the current render
// function to them, so a new `render` reaches every panel without the library re-adding it.
const RenderContext = createContext<(panelId: string) => ReactNode>(() => null);

function PanelBody(props: IDockviewPanelProps) {
  const render = useContext(RenderContext);
  return createElement('div', { className: 'dock-panel-body' }, render(props.api.id));
}
const FixedTab = (props: IDockviewPanelHeaderProps) => createElement(DockviewDefaultTab, { ...props, hideClose: true });
const ClosableTab = (props: IDockviewPanelHeaderProps) => createElement(DockviewDefaultTab, props);

const components = { panel: PanelBody };
const tabComponents = { fixed: FixedTab, closable: ClosableTab };

export function DockView(props: { panels: DockPanelSpec[]; render(panelId: string): ReactNode; onReady(handle: DockHandle): void }) {
  const specsRef = useRef(new Map<string, DockPanelSpec>());
  specsRef.current = new Map(props.panels.map((p) => [p.id, p]));
  const onReadyRef = useRef(props.onReady);
  onReadyRef.current = props.onReady;
  const apiRef = useRef<DockviewApi | null>(null);

  // Titles may change after a panel was added.
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    for (const spec of props.panels) {
      const panel = api.getPanel(spec.id);
      if (panel && panel.title !== spec.title) panel.setTitle(spec.title);
    }
  }, [props.panels]);

  return createElement(
    RenderContext.Provider,
    { value: props.render },
    createElement(DockviewReact, {
      className: 'dock-frame',
      theme: themeDark,
      components,
      tabComponents,
      // A floating group is a role="dialog" element, which would switch off arrow-key stepping.
      disableFloatingGroups: true,
      onReady: (event) => {
        apiRef.current = event.api;
        onReadyRef.current(createDockHandle(event.api, () => specsRef.current));
      },
    }),
  );
}
