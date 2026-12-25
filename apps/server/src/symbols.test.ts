import { describe, expect, it } from 'vitest';
import { SymbolService, parseSymbols, requestWeightLimit } from './symbols';
import { fixture } from './testFixtures';

const exchangeInfo = fixture('exchangeInfo.json');
const fundingInfo = fixture<any[]>('fundingInfo.json');

describe('parseSymbols', () => {
  const symbols = parseSymbols(exchangeInfo, fundingInfo);
  const ids = symbols.map((s) => s.id);

  it('keeps trading USDT perpetuals, including TradFi perpetuals', () => {
    expect(ids).toEqual(expect.arrayContaining(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'WLDUSDT_PERP', '1000PEPEUSDT_PERP', 'SOLUSDT_PERP', 'XAUUSDT_PERP']));
    expect(ids).toHaveLength(6);
  });

  it('drops USDC pairs, non-trading symbols and delivery contracts', () => {
    expect(ids).not.toContain('BTCUSDC_PERP');
    expect(ids).not.toContain('OMGUSDT_PERP');
    expect(ids.some((id) => id.startsWith('BTCUSDT_2'))).toBe(false);
  });

  it('derives price decimals from tickSize', () => {
    const decimals = Object.fromEntries(symbols.map((s) => [s.id, s.priceDecimals]));
    expect(decimals).toMatchObject({ BTCUSDT_PERP: 1, ETHUSDT_PERP: 2, WLDUSDT_PERP: 4, '1000PEPEUSDT_PERP': 7, SOLUSDT_PERP: 2 });
  });

  it('marks TradFi perpetuals and takes quantity decimals from quantityPrecision', () => {
    const byId = Object.fromEntries(symbols.map((s) => [s.id, s]));
    expect(byId.XAUUSDT_PERP).toMatchObject({ kind: 'tradfi', qtyDecimals: 3 });
    expect(byId.BTCUSDT_PERP).toMatchObject({ kind: 'crypto', qtyDecimals: 3, priceDecimals: 1 });
    expect(byId['1000PEPEUSDT_PERP']).toMatchObject({ kind: 'crypto', qtyDecimals: 0, priceDecimals: 7 });
  });

  it('reads the request-weight limit from rateLimits', () => {
    expect(requestWeightLimit(exchangeInfo)).toBe(2400);
    expect(requestWeightLimit({ rateLimits: [{ rateLimitType: 'ORDERS', interval: 'MINUTE', intervalNum: 1, limit: 1200 }] })).toBeNull();
    expect(requestWeightLimit(null)).toBeNull();
  });

  it('fills base, quote and exchange', () => {
    expect(symbols.find((s) => s.id === '1000PEPEUSDT_PERP')).toMatchObject({ base: '1000PEPE', quote: 'USDT', exchange: 'binance' });
  });

  it('takes the funding interval from fundingInfo and defaults to 8 hours', () => {
    const custom = parseSymbols(exchangeInfo, [{ symbol: 'WLDUSDT', fundingIntervalHours: 4 }]);
    expect(custom.find((s) => s.id === 'WLDUSDT_PERP')!.fundingIntervalHours).toBe(4);
    expect(custom.find((s) => s.id === 'BTCUSDT_PERP')!.fundingIntervalHours).toBe(8);
  });

  it('skips malformed entries and keeps the rest', () => {
    const broken = { symbols: [{ symbol: 'BADUSDT', status: 'TRADING', quoteAsset: 'USDT', contractType: 'PERPETUAL' }, null, ...exchangeInfo.symbols] };
    expect(parseSymbols(broken, []).map((s) => s.id)).toEqual(ids);
  });

  it('returns an empty list for an unexpected payload', () => {
    expect(parseSymbols({}, [])).toEqual([]);
    expect(parseSymbols(null, null as any)).toEqual([]);
  });
});

describe('SymbolService', () => {
  const rest = {
    pausedUntil: () => 0,
    get: async (path: string) => (path.includes('exchangeInfo') ? exchangeInfo : fundingInfo) as any,
  };

  it('loads symbols and answers lookups', async () => {
    const service = new SymbolService(rest);
    await service.load();
    expect(service.all()).toHaveLength(6);
    expect(service.has('BTCUSDT_PERP')).toBe(true);
    expect(service.has('BTCUSDC_PERP')).toBe(false);
    expect(service.get('BTCUSDT_PERP')?.priceDecimals).toBe(1);
  });

  it('notifies listeners when the list is loaded', async () => {
    const service = new SymbolService(rest);
    let seen = 0;
    service.onChange((list) => (seen = list.length));
    await service.load();
    expect(seen).toBe(6);
  });

  it('reports the weight limit when the list is loaded', async () => {
    const service = new SymbolService(rest);
    const limits: number[] = [];
    service.onWeightLimit((limit) => limits.push(limit));
    await service.load();
    expect(limits).toEqual([2400]);
  });

  it('delistedAt: the delivery date of a perpetual that is not trading any more, and only that', async () => {
    const make = (status: string, deliveryDate: number) => ({ symbol: 'XUSDT', status, quoteAsset: 'USDT', contractType: 'PERPETUAL', deliveryDate, filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.1' }] });
    let listed: object[] = [make('TRADING', 5000)];
    const service = new SymbolService({ pausedUntil: () => 0, get: async (path: string) => (path.includes('exchangeInfo') ? { symbols: [...exchangeInfo.symbols, ...listed] } : fundingInfo) as any });
    await service.load();
    expect(service.delistedAt('XUSDT_PERP')).toBeNull();
    listed = [make('SETTLING', 6000)];
    await service.load();
    expect(service.delistedAt('XUSDT_PERP')).toBe(6000);
    expect(service.delistedAt('NEVERUSDT_PERP')).toBeNull();
    // Binance drops old coins from the list after a while: what it said stays true.
    listed = [];
    await service.load();
    expect(service.delistedAt('XUSDT_PERP')).toBe(6000);
    listed = [make('TRADING', 9000)];
    await service.load();
    expect(service.delistedAt('XUSDT_PERP')).toBeNull();
  });

  it('fundingHours: what fundingInfo said last, never the 8 h guess', async () => {
    let info: unknown = [{ symbol: 'BTCUSDT', fundingIntervalHours: 4 }];
    const service = new SymbolService({
      pausedUntil: () => 0,
      get: async (path: string) => {
        if (path.includes('exchangeInfo')) return exchangeInfo;
        if (info === null) throw new Error('down');
        return info as any;
      },
    });
    await service.load();
    expect([service.fundingHours('BTCUSDT_PERP'), service.fundingHours('ETHUSDT_PERP')]).toEqual([4, null]);
    info = null;
    await service.load();
    expect(service.fundingHours('BTCUSDT_PERP')).toBe(4);
  });

  it('keeps the previous list when a refresh fails', async () => {
    let fail = false;
    const flaky = { pausedUntil: () => 0, get: async (path: string) => { if (fail) throw new Error('down'); return rest.get(path); } };
    const service = new SymbolService(flaky);
    await service.load();
    fail = true;
    await expect(service.load()).rejects.toThrow('down');
    expect(service.all()).toHaveLength(6);
  });
});
