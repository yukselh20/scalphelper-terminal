import { decimalsFromTickSize, symbolKind, toSymbolId, type SymbolInfo } from '@scalphelper/shared';
import type { BinanceRest } from './binanceRest';

/** Binance symbol -> hours between two settlements, for the coins fundingInfo names. */
function fundingIntervals(fundingInfo: any[] | null | undefined): Map<string, number> {
  const intervals = new Map<string, number>();
  for (const f of Array.isArray(fundingInfo) ? fundingInfo : []) {
    if (f && typeof f.symbol === 'string' && Number(f.fundingIntervalHours) > 0) intervals.set(f.symbol, Number(f.fundingIntervalHours));
  }
  return intervals;
}

/** Trading USDT-quoted perpetuals (crypto and TradFi) from Binance exchangeInfo + fundingInfo. */
export function parseSymbols(exchangeInfo: any, fundingInfo: any[] | null | undefined): SymbolInfo[] {
  const intervals = fundingIntervals(fundingInfo);
  const out: SymbolInfo[] = [];
  for (const s of Array.isArray(exchangeInfo?.symbols) ? exchangeInfo.symbols : []) {
    if (!s || s.status !== 'TRADING' || s.quoteAsset !== 'USDT') continue;
    if (!String(s.contractType ?? '').endsWith('PERPETUAL')) continue;
    const tick = Array.isArray(s.filters) ? s.filters.find((f: any) => f?.filterType === 'PRICE_FILTER')?.tickSize : undefined;
    if (typeof tick !== 'string' || typeof s.symbol !== 'string') continue;
    out.push({
      id: toSymbolId(s.symbol),
      exchange: 'binance',
      base: String(s.baseAsset ?? s.symbol.replace(/USDT$/, '')),
      quote: 'USDT',
      priceDecimals: decimalsFromTickSize(tick),
      qtyDecimals: Number.isInteger(s.quantityPrecision) && s.quantityPrecision >= 0 ? s.quantityPrecision : 0,
      fundingIntervalHours: intervals.get(s.symbol) ?? 8,
      kind: symbolKind(s),
    });
  }
  return out;
}

/** `REQUEST_WEIGHT` per minute from exchangeInfo.rateLimits, or null when it is not there. */
export function requestWeightLimit(exchangeInfo: any): number | null {
  const rule = (Array.isArray(exchangeInfo?.rateLimits) ? exchangeInfo.rateLimits : []).find(
    (r: any) => r?.rateLimitType === 'REQUEST_WEIGHT' && r?.interval === 'MINUTE' && Number(r?.intervalNum) === 1,
  );
  const limit = Number(rule?.limit);
  return Number.isFinite(limit) && limit > 0 ? limit : null;
}

export class SymbolService {
  private byId = new Map<string, SymbolInfo>();
  /** Delivery dates of perpetuals that stopped trading; kept when Binance drops them from the list. */
  private readonly delisted = new Map<string, number>();
  /** Funding intervals as fundingInfo gave them last. */
  private hours = new Map<string, number>();
  private readonly listeners: Array<(list: SymbolInfo[]) => void> = [];
  private timer: NodeJS.Timeout | null = null;
  private readonly weightListeners: Array<(limit: number) => void> = [];

  constructor(
    private readonly rest: BinanceRest,
    private readonly refreshMs = 10 * 60_000,
  ) {}

  /** Fetches the symbol list. On failure the previous list stays in place and the error is rethrown. */
  async load(): Promise<void> {
    const [exchangeInfo, fundingInfo]: [any, any[]] = await Promise.all([
      this.rest.get('/fapi/v1/exchangeInfo'),
      this.rest.get<any[]>('/fapi/v1/fundingInfo').catch(() => []),
    ]);
    const list = parseSymbols(exchangeInfo, fundingInfo);
    const limit = requestWeightLimit(exchangeInfo);
    if (limit !== null) for (const listener of this.weightListeners) listener(limit);
    if (list.length === 0) throw new Error('Binance exchangeInfo contained no tradable USDT perpetuals');
    // A failed read keeps what is known.
    const intervals = fundingIntervals(fundingInfo);
    if (intervals.size > 0) this.hours = new Map([...intervals].map(([symbol, hours]) => [toSymbolId(symbol), hours]));
    for (const s of Array.isArray(exchangeInfo?.symbols) ? exchangeInfo.symbols : []) {
      if (typeof s?.symbol !== 'string' || !String(s.contractType ?? '').endsWith('PERPETUAL')) continue;
      if (s.status === 'TRADING') this.delisted.delete(toSymbolId(s.symbol));
      else if (Number(s.deliveryDate) > 0) this.delisted.set(toSymbolId(s.symbol), Number(s.deliveryDate));
    }
    this.byId = new Map(list.map((s) => [s.id, s]));
    for (const listener of this.listeners) listener(list);
  }

  startRefreshing(onError: (err: unknown) => void = () => {}): void {
    this.timer = setInterval(() => void this.load().catch(onError), this.refreshMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  all(): SymbolInfo[] {
    return [...this.byId.values()];
  }

  get(id: string): SymbolInfo | undefined {
    return this.byId.get(id);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  /** When exchangeInfo says the coin was, or will be, delisted; null while it trades or was never named. */
  delistedAt(id: string): number | null {
    return this.delisted.get(id) ?? null;
  }

  /** Hours between two funding settlements; null when fundingInfo has not said. */
  fundingHours(id: string): number | null {
    return this.hours.get(id) ?? null;
  }

  /** Reports Binance's request-weight limit per minute each time the symbol list is loaded. */
  onWeightLimit(listener: (limit: number) => void): void {
    this.weightListeners.push(listener);
  }

  onChange(listener: (list: SymbolInfo[]) => void): void {
    this.listeners.push(listener);
  }
}
