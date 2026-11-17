import { toSymbolId } from '@scalphelper/shared';

export interface UniverseSymbol {
  /** Binance name, e.g. `BTCUSDT`. */
  binance: string;
  /** App symbol id, e.g. `BTCUSDT_PERP`. */
  id: string;
  kind: 'crypto' | 'tradfi';
}

/**
 * USDT-quoted perpetuals from the klines folder names (delisted included). Quarterly delivery
 * contracts carry `_YYMMDD` and are left out. TradFi when on the static list or
 * `TRADIFI_PERPETUAL` in the current exchangeInfo; everything else is crypto.
 */
export function buildUniverse(folders: string[], tradfiStatic: string[], exchangeInfo: unknown | null): UniverseSymbol[] {
  const tradfi = new Set(tradfiStatic);
  const symbols = (exchangeInfo as { symbols?: unknown } | null)?.symbols;
  for (const s of Array.isArray(symbols) ? symbols : []) {
    if (s && s.contractType === 'TRADIFI_PERPETUAL' && typeof s.symbol === 'string') tradfi.add(s.symbol);
  }
  const names = new Set<string>();
  for (const folder of folders) {
    const name = folder.split('/').filter(Boolean).at(-1) ?? '';
    if (/^[A-Z0-9]+USDT$/.test(name)) names.add(name);
  }
  return [...names].sort().map((binance) => ({ binance, id: toSymbolId(binance), kind: tradfi.has(binance) ? 'tradfi' : 'crypto' }));
}
