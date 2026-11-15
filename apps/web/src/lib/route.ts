import { idToSlug, slugToId } from '@scalphelper/shared';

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
