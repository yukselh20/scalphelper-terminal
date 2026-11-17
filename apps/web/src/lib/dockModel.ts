import type { PanelRecord } from '@scalphelper/shared';
import type { DockPlacement } from './dockPort';

// Which panels go where by default, decided here without the dock library (dockPort maps it).

const TITLES: Record<PanelRecord['kind'], string> = {
  coinTabs: 'Charts',
  reference: 'Reference',
  lists: 'Lists',
  marketOverview: 'Market Overview',
  news: 'News',
  alerts: 'Alerts',
};
const LISTS_WIDTH_PX = 700;
const REFERENCE_HEIGHT = 0.28;

export function panelTitle(panel: PanelRecord): string {
  return TITLES[panel.kind];
}

/**
 * As in the reference image: the coin tabs fill the left, the lists are 700 px wide on the right,
 * the reference chart sits below the coin tabs (0.28 of the height), Market Overview and News below
 * the lists. Further reference panels are stacked with the first one.
 */
export function defaultPlacements(panels: PanelRecord[]): DockPlacement[] {
  const of = (kind: PanelRecord['kind']) => panels.filter((p) => p.kind === kind);
  const coinTabs = of('coinTabs')[0];
  const lists = of('lists')[0];
  const [firstRef, ...moreRefs] = of('reference');
  const overview = of('marketOverview')[0];
  const news = of('news')[0];
  const out: DockPlacement[] = [];
  if (coinTabs) out.push({ id: coinTabs.id });
  if (lists) out.push({ id: lists.id, ...(coinTabs ? { beside: { panel: coinTabs.id, direction: 'right' as const } } : {}), widthPx: LISTS_WIDTH_PX });
  if (firstRef) {
    out.push({ id: firstRef.id, ...(coinTabs ? { beside: { panel: coinTabs.id, direction: 'below' as const } } : {}), heightRatio: REFERENCE_HEIGHT });
    for (const ref of moreRefs) out.push({ id: ref.id, beside: { panel: firstRef.id, direction: 'within' } });
  }
  if (overview) out.push({ id: overview.id, ...(lists ? { beside: { panel: lists.id, direction: 'below' as const } } : {}) });
  if (news) {
    const above = overview ?? lists;
    out.push({ id: news.id, ...(above ? { beside: { panel: above.id, direction: 'below' as const } } : {}) });
  }
  const alerts = of('alerts')[0];
  if (alerts) {
    // A tab in the Market Overview group; below the lists when that is closed.
    if (overview) out.push({ id: alerts.id, beside: { panel: overview.id, direction: 'within' } });
    else out.push({ id: alerts.id, ...(lists ? { beside: { panel: lists.id, direction: 'below' as const } } : {}) });
  }
  return out;
}

/**
 * The id of the Alerts panel when a saved arrangement holds every other panel of the layout and
 * nothing more (saved before milestone 4): it is then kept and the panel added to it.
 */
export function onlyAlertsMissing(panels: PanelRecord[], dockPanelIds: string[]): string | null {
  const alerts = panels.find((p) => p.kind === 'alerts');
  if (!alerts || dockPanelIds.includes(alerts.id)) return null;
  return arrangementMatches(panels.filter((p) => p !== alerts), dockPanelIds) ? alerts.id : null;
}

/** The saved arrangement holds exactly the layout's panels. */
export function arrangementMatches(panels: PanelRecord[], dockPanelIds: string[]): boolean {
  const wanted = new Set(panels.map((p) => p.id));
  return dockPanelIds.length === wanted.size && dockPanelIds.every((id) => wanted.has(id));
}
