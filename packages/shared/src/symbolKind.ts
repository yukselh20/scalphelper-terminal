import type { SymbolInfo } from './types';

/**
 * Crypto or TradFi (stocks, metals, FX and the like), from Binance's own exchangeInfo fields: a
 * TradFi contract has contract type `TRADIFI_PERPETUAL`, and "TradFi" among its underlying
 * sub-types. The live symbol list and the backtest universe both classify with this, so the
 * setup's crypto ranks count the same coins in both.
 */
export function symbolKind(contract: { contractType?: unknown; underlyingSubType?: unknown; [field: string]: unknown } | null | undefined): SymbolInfo['kind'] {
  if (contract?.contractType === 'TRADIFI_PERPETUAL') return 'tradfi';
  const sub = contract?.underlyingSubType;
  return Array.isArray(sub) && sub.includes('TradFi') ? 'tradfi' : 'crypto';
}
