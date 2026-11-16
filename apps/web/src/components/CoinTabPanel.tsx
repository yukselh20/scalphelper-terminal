import { LIMITS, formatPrice, toBinanceSymbol } from '@scalphelper/shared';
import type { StoreApi } from 'zustand';
import { useStore } from 'zustand';
import type { CrosshairHub } from '../lib/crosshair';
import type { TabsState } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { ChartPane } from './ChartPane';
import { Menu } from './Menu';

interface Props {
  store: StoreApi<TabsState>;
  /** Changes when a reconnect means live data may have been missed. */
  epoch: number;
  crosshair: CrosshairHub;
}

/** One row up to 4 panes, two up to 8, three up to 12, four up to 16. */
export function gridRows(paneCount: number): number {
  return Math.max(1, Math.ceil(paneCount / 4));
}

function TabLabel({ symbolId }: { symbolId: string }) {
  const info = useWatchlistStore((s) => s.symbols[symbolId]);
  const price = useWatchlistStore((s) => s.rows[symbolId]?.price ?? null);
  return (
    <>
      <span className="tab-name">{info?.base ?? toBinanceSymbol(symbolId)}</span>
      <span className="tab-price">{formatPrice(price, info?.priceDecimals ?? 2)}</span>
    </>
  );
}

/**
 * The coin tabs and the pane grid of the active tab. Only the active tab's charts exist: inactive
 * tabs are just data in the store, and their charts are created when the tab is switched to.
 */
export function CoinTabPanel({ store, epoch, crosshair }: Props) {
  const workspace = useStore(store, (s) => s.workspace);
  const hasTemplate = useStore(store, (s) => s.file.settings.template !== null);
  const symbols = useWatchlistStore((s) => s.symbols);
  const active = workspace.tabs.find((t) => t.id === workspace.activeTabId) ?? workspace.tabs[0]!;
  const rows = gridRows(active.panes.length);
  const columns = Math.ceil(active.panes.length / rows);
  const actions = store.getState();
  const nameOf = (symbolId: string) => symbols[symbolId]?.base ?? toBinanceSymbol(symbolId);

  const activate = (tabId: string) => {
    if (tabId !== workspace.activeTabId) actions.activateTab(tabId);
  };

  return (
    <section className="tabs-panel">
      <div className="tab-strip">
        <div role="tablist" aria-label="Coin tabs" className="tab-list">
          {workspace.tabs.map((tab) => (
            <div key={tab.id} className={`tab${tab.id === active.id ? ' active' : ''}`}>
              <button type="button" role="tab" aria-selected={tab.id === active.id} className="tab-main" onClick={() => activate(tab.id)}>
                <TabLabel symbolId={tab.symbolId} />
              </button>
              {workspace.tabs.length > 1 && (
                <button type="button" className="tab-close" aria-label={`Close ${nameOf(tab.symbolId)} tab`} title="Close tab" onClick={() => actions.closeTab(tab.id)}>
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
        <button type="button" className="tab-add" aria-label="New tab" title="New tab on this coin" disabled={workspace.tabs.length >= LIMITS.tabs} onClick={() => actions.newTab()}>
          +
        </button>
        <span className="spacer" />
        <button type="button" className="tab-add" aria-label="Add pane" title="Add a pane to this tab" disabled={active.panes.length >= LIMITS.panes} onClick={() => actions.addPane()}>
          ▦ +
        </button>
        <Menu
          label="⋯"
          ariaLabel="Pane options"
          className="pane-options"
          items={[
            { id: 'save', label: 'Save panes as default for new tabs' },
            { id: 'reset', label: 'Reset default', disabled: !hasTemplate },
          ]}
          onPick={(id) => (id === 'save' ? actions.saveTemplate() : actions.resetTemplate())}
        />
      </div>
      {/* Keyed by tab: switching tabs unmounts these charts and mounts the other tab's. A coin
          change keeps the key, so the charts are reused. */}
      <div key={active.id} role="tabpanel" className="pane-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
        {active.panes.map((pane) => (
          <ChartPane key={pane.id} paneId={pane.id} symbolId={active.symbolId} tf={pane.tf} indicators={pane.indicators} canRemove={active.panes.length > 1} epoch={epoch} crosshair={crosshair} />
        ))}
      </div>
    </section>
  );
}
