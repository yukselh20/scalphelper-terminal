import { activeTab, type ChartPair, type ClientMsg, type ReferenceRecord, type Workspace } from '@scalphelper/shared';

/** The server keeps at most this many pre-load pairs per client; see VIEW_CAPS on the server. */
const PRELOAD_CAP = 200;
/** The server's cap on 5-second OI symbols per client. */
const FAST_CAP = 4;

export interface ViewInput {
  workspace: Workspace;
  /** The reference panels of the active layout. */
  reference: ReferenceRecord[];
  preloadTarget: string | null;
  /** The symbols of the visible list rows (used from the lists panel on). */
  listWindow: string[];
  recentTabIds: string[];
}

/**
 * What this window needs from the server right now. `charts`: the mounted panes (the active tab,
 * then each reference panel). `fast`: the coins that get the 5-second OI poll, the active one first. `preload`: what should be warm on the server,
 * most important first: the coin the user is likely to step to next, then the other open tabs,
 * most recently used first. Both sides cut the list from the end.
 */
export function buildView({ workspace: ws, reference, preloadTarget, recentTabIds }: ViewInput): ClientMsg {
  const active = activeTab(ws);
  const charts: ChartPair[] = [];
  const seen = new Set<string>();
  const add = (list: ChartPair[], symbol: string, interval: ChartPair['interval']) => {
    const key = `${symbol}|${interval}`;
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ symbol, interval });
  };
  for (const pane of active.panes) add(charts, active.symbolId, pane.tf);
  for (const ref of reference) add(charts, ref.symbolId, ref.pane.tf);
  const fast = [...new Set([active.symbolId, ...reference.map((r) => r.symbolId)])].slice(0, FAST_CAP);

  const preload: ChartPair[] = [];
  if (preloadTarget) for (const pane of active.panes) add(preload, preloadTarget, pane.tf);
  const inactive = ws.tabs.filter((t) => t.id !== active.id);
  const rank = (id: string) => {
    const at = recentTabIds.indexOf(id);
    return at === -1 ? Infinity : at;
  };
  for (const tab of [...inactive].sort((a, b) => rank(a.id) - rank(b.id))) {
    for (const pane of tab.panes) add(preload, tab.symbolId, pane.tf);
  }
  return { type: 'view', charts, fast, preload: preload.slice(0, PRELOAD_CAP) };
}
