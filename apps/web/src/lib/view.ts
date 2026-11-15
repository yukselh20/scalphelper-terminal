import { activeTab, type ChartPair, type ClientMsg, type Workspace } from '@scalphelper/shared';

/** The server keeps at most this many pre-load pairs per client; see VIEW_CAPS on the server. */
const PRELOAD_CAP = 200;

/**
 * What this window needs from the server right now. `charts`: the mounted panes (the active tab).
 * `fast`: the coin that gets the 5-second OI poll. `preload`: what should be warm on the server,
 * most important first: the coin the user is likely to step to next, then the other open tabs,
 * most recently used first. Both sides cut the list from the end.
 */
export function buildView(ws: Workspace, preloadTarget: string | null, recentTabIds: string[]): ClientMsg {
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
  return { type: 'view', charts, fast: [active.symbolId], preload: preload.slice(0, PRELOAD_CAP) };
}
