import { activeLayout } from '@scalphelper/shared';
import { useStore, type StoreApi } from 'zustand';
import type { CrosshairHub } from '../lib/crosshair';
import type { TabsState } from '../stores/tabsStore';
import { ChartPane } from './ChartPane';

interface Props {
  store: StoreApi<TabsState>;
  panelId: string;
  epoch: number;
  /** The coin tabs' hub: the crosshair is synced by time with their panes, both ways. */
  crosshair: CrosshairHub;
}

/** A chart on a fixed symbol (BTC, D by default). Only its own header changes the symbol. */
export function ReferencePanel({ store, panelId, epoch, crosshair }: Props) {
  const record = useStore(store, (s) => activeLayout(s.file).state.reference.find((r) => r.panelId === panelId));
  if (!record) return null;
  const { pane } = record;
  return (
    <div className="reference-panel">
      <ChartPane
        paneId={pane.id}
        symbolId={record.symbolId}
        tf={pane.tf}
        indicators={pane.indicators}
        canRemove={false}
        epoch={epoch}
        crosshair={crosshair}
        lane="reference"
        onPickSymbol={(symbolId) => store.getState().setReferenceSymbol(panelId, symbolId)}
      />
    </div>
  );
}
