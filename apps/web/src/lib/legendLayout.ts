import type { LegendRow } from './paneEngine';

/** Legend rows of one chart pane, placed at the pane's top-left and kept off the price axis. */
export interface LegendGroup {
  paneIndex: number;
  /** px from the top of the chart container. */
  top: number;
  /** px from the right edge of the chart container. */
  right: number;
  /** Infinite before the chart has reported its panes. */
  maxHeight: number;
  rows: LegendRow[];
}

/** A pane lower than this has no room for a legend row. */
const MIN_PANE_HEIGHT = 18;

/**
 * One group per pane that has rows: overlays (and hidden or unavailable rows) in the price pane,
 * each sub-pane indicator in its own sub-pane. A row whose pane has no box goes to the price pane.
 */
export function legendGroups(rows: LegendRow[], boxes: { top: number; height: number }[], axisWidth: number): LegendGroup[] {
  const priceBox = boxes[0] ?? { top: 0, height: Infinity };
  const byPane = new Map<number, LegendRow[]>();
  for (const row of rows) {
    const index = boxes[row.paneIndex] ? row.paneIndex : 0;
    const list = byPane.get(index);
    if (list) list.push(row);
    else byPane.set(index, [row]);
  }
  const groups: LegendGroup[] = [];
  for (const [paneIndex, paneRows] of [...byPane].sort((a, b) => a[0] - b[0])) {
    const box = paneIndex === 0 ? priceBox : boxes[paneIndex]!;
    if (box.height < MIN_PANE_HEIGHT) continue;
    groups.push({ paneIndex, top: box.top + 2, right: axisWidth + 4, maxHeight: box.height - 2, rows: paneRows });
  }
  return groups;
}
