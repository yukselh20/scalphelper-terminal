import { idToSlug, isTimeframeId, slugToId, type TimeframeId } from '@scalphelper/shared';

const PATTERN = /^\/chart\/binance\/([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z0-9]+)\/?$/;

export function buildChartPath(symbolId: string, tf: TimeframeId): string {
  return `/chart/binance/${idToSlug(symbolId)}/${tf}`;
}

/** Case-sensitive on purpose: '1m' is a minute, and '1M' is not a valid timeframe id. */
export function parseChartPath(path: string): { symbolId: string; tf: TimeframeId } | null {
  const match = PATTERN.exec(path);
  if (!match) return null;
  const tf = match[2]!;
  if (!isTimeframeId(tf)) return null;
  return { symbolId: slugToId(match[1]!), tf };
}

const COIN_PATTERN = /^\/chart\/binance\/([a-z0-9]+(?:-[a-z0-9]+)*)(?:\/[a-z0-9]+)?\/?$/i;

/** The URL describes the active tab's coin: /chart/binance/<slug>. */
export function buildCoinPath(symbolId: string): string {
  return `/chart/binance/${idToSlug(symbolId)}`;
}

/** Also accepts the Milestone 1 form with a timeframe at the end; the timeframe is ignored. */
export function parseCoinPath(path: string): { symbolId: string } | null {
  const match = COIN_PATTERN.exec(path);
  return match ? { symbolId: slugToId(match[1]!) } : null;
}
