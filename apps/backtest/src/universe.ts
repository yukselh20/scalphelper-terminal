import { symbolKind, toSymbolId } from '@scalphelper/shared';

export interface UniverseSymbol {
  /** Binance name, e.g. `BTCUSDT`. */
  binance: string;
  /** App symbol id, e.g. `BTCUSDT_PERP`. */
  id: string;
  kind: 'crypto' | 'tradfi';
}

/**
 * USDT-quoted perpetuals from the klines folder names (delisted included). Quarterly delivery
 * contracts carry `_YYMMDD` and are left out. Crypto or TradFi by the shared `symbolKind`, from
 * the current exchangeInfo, which also lists delisted symbols (status SETTLING); a symbol it no
 * longer lists at all is crypto (every such one in 2026-11 is an old crypto name).
 */
export function buildUniverse(folders: string[], exchangeInfo: unknown | null): UniverseSymbol[] {
  const tradfi = new Set<string>();
  const symbols = (exchangeInfo as { symbols?: unknown } | null)?.symbols;
  for (const s of Array.isArray(symbols) ? symbols : []) {
    if (s && typeof s.symbol === 'string' && symbolKind(s) === 'tradfi') tradfi.add(s.symbol);
  }
  const names = new Set<string>();
  for (const folder of folders) {
    const name = folder.split('/').filter(Boolean).at(-1) ?? '';
    if (/^[A-Z0-9]+USDT$/.test(name)) names.add(name);
  }
  return [...names].sort().map((binance) => ({ binance, id: toSymbolId(binance), kind: tradfi.has(binance) ? 'tradfi' : 'crypto' }));
}
