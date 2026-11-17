import type { Fundamentals, SymbolInfo } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { FundamentalsService } from './fundamentals';
import { fixture } from './testFixtures';

const sym = (base: string, kind: SymbolInfo['kind'] = 'crypto'): SymbolInfo => ({
  id: `${base}USDT_PERP`,
  exchange: 'binance',
  base,
  quote: 'USDT',
  priceDecimals: 2,
  qtyDecimals: 0,
  fundingIntervalHours: 8,
  kind,
});

const markets = fixture<any[]>('coingecko.markets.json');
const symbolsAnswer = fixture<{ supported: boolean; body: any[] }>('coingecko.symbols.json').body;
const coinPage = fixture<any>('coingecko.coin.json');
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const price = (id: string) => markets.find((m) => m.id === id)!.current_price as number;

function setup(options: { overrides?: Record<string, string | null>; symbolsLookup?: boolean; load?: unknown } = {}) {
  const state = {
    now: Date.UTC(2026, 10, 17, 12),
    calls: [] as { path: string; params: Record<string, string> }[],
    used: 0,
    cap: 8000,
    extraRows: [] as any[],
    patchRow: (row: any) => row,
    homepage: coinPage.links.homepage as string[],
    futures: new Map<string, number | null>([
      ['BTCUSDT_PERP', price('bitcoin')],
      ['1000PEPEUSDT_PERP', price('pepe') * 1000],
      ['WLDUSDT_PERP', price('worldcoin-wld')],
      ['XAUUSDT_PERP', 4000],
    ]),
    saved: null as unknown,
    records: [] as Fundamentals[],
  };
  const rows = () => [...markets, ...state.extraRows].map((r) => state.patchRow({ ...r }));
  const service = new FundamentalsService({
    cg: {
      get: async (path, params) => {
        state.calls.push({ path, params });
        if (path === '/coins/markets' && params.symbols) {
          const wanted = params.symbols.split(',');
          return [...symbolsAnswer, ...state.extraRows].filter((r) => wanted.includes(r.symbol)).map((r) => state.patchRow({ ...r }));
        }
        if (path === '/coins/markets' && params.ids) {
          const wanted = params.ids.split(',');
          return rows().filter((r) => wanted.includes(r.id));
        }
        if (path === '/coins/markets' && params.page) return params.page === '1' ? rows() : [];
        if (path.startsWith('/coins/')) return { ...coinPage, id: path.slice('/coins/'.length), links: { ...coinPage.links, homepage: state.homepage } };
        throw new Error(`unexpected ${path}`);
      },
      used: () => ({ used: state.used, cap: state.cap }),
    },
    symbols: { all: () => [sym('BTC'), sym('1000PEPE'), sym('WLD'), sym('XAU', 'tradfi')] },
    futuresPrice: (id) => state.futures.get(id) ?? null,
    load: () => options.load ?? null,
    save: (data) => (state.saved = JSON.parse(JSON.stringify(data))),
    overrides: options.overrides ?? {},
    symbolsLookup: options.symbolsLookup ?? true,
    now: () => state.now,
  });
  service.onRecord((r) => state.records.push(r));
  return { service, state };
}

const bases = (s: FundamentalsService) => s.table().map((r) => r.base).sort();
const record = (s: FundamentalsService, base: string) => s.table().find((r) => r.base === base);
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('FundamentalsService mapping', () => {
  it('maps the listed crypto bases in one symbols call and fills the table', async () => {
    const { service, state } = setup();
    await service.tick();
    expect(state.calls).toEqual([{ path: '/coins/markets', params: { vs_currency: 'usd', symbols: 'btc,pepe,wld', include_tokens: 'top' } }]);
    expect(bases(service)).toEqual(['1000PEPE', 'BTC', 'WLD']);
    expect(record(service, '1000PEPE')).toMatchObject({ base: '1000PEPE', id: 'pepe', name: 'Pepe' });
    const btc = markets.find((m) => m.id === 'bitcoin')!;
    expect(record(service, 'BTC')).toMatchObject({
      id: 'bitcoin',
      marketCap: btc.market_cap,
      marketCapChgPct: btc.market_cap_change_percentage_24h,
      volume24h: btc.total_volume,
      circulating: btc.circulating_supply,
      total: btc.total_supply,
      max: btc.max_supply,
      fdv: btc.fully_diluted_valuation,
      category: null,
      website: null,
      updatedAt: state.now,
    });
  });

  it('accepts PEPE only through the contract multiplier', async () => {
    const { service, state } = setup();
    state.futures.set('1000PEPEUSDT_PERP', price('pepe')); // as if the multiplier were ignored
    await service.tick();
    expect(record(service, '1000PEPE')).toBeUndefined();
  });

  it('rejects a candidate 30 % off the futures price', async () => {
    const { service, state } = setup();
    state.futures.set('WLDUSDT_PERP', price('worldcoin-wld') * 1.3);
    await service.tick();
    expect(record(service, 'WLD')).toBeUndefined();
  });

  it('waits for a futures price before deciding, without asking again', async () => {
    const { service, state } = setup();
    state.futures.set('WLDUSDT_PERP', null);
    await service.tick();
    expect(record(service, 'WLD')).toBeUndefined();
    state.futures.set('WLDUSDT_PERP', price('worldcoin-wld'));
    state.now += MIN;
    await service.tick();
    expect(record(service, 'WLD')).toMatchObject({ id: 'worldcoin-wld' });
    expect(state.calls.filter((c) => c.params.symbols)).toHaveLength(1);
  });

  it('uses an override id', async () => {
    const { service, state } = setup({ overrides: { WLD: 'other-wld' } });
    state.extraRows = [{ ...markets.find((m) => m.id === 'worldcoin-wld')!, id: 'other-wld', name: 'Other WLD' }];
    await service.tick();
    expect(record(service, 'WLD')).toMatchObject({ id: 'other-wld', name: 'Other WLD' });
    expect(state.calls[0]!.params.symbols).toBe('btc,pepe');
  });

  it('gives no record for an override of null', async () => {
    const { service } = setup({ overrides: { WLD: null } });
    await service.tick();
    expect(record(service, 'WLD')).toBeUndefined();
  });

  it('keeps missing supply figures null', async () => {
    const { service, state } = setup();
    state.patchRow = (row) => (row.id === 'pepe' ? { ...row, max_supply: null, fully_diluted_valuation: null, total_supply: null } : row);
    await service.tick();
    expect(record(service, '1000PEPE')).toMatchObject({ max: null, fdv: null, total: null });
  });

  it('pages through the top coins when the symbols lookup is not supported', async () => {
    const { service, state } = setup({ symbolsLookup: false });
    await service.tick();
    expect(state.calls[0]).toEqual({ path: '/coins/markets', params: { vs_currency: 'usd', order: 'market_cap_desc', per_page: '250', page: '1' } });
    expect(state.calls.length).toBeLessThanOrEqual(8);
    expect(bases(service)).toEqual(['1000PEPE', 'BTC', 'WLD']);
  });

  it('takes the coin with the larger market cap when two share a ticker', async () => {
    const { service, state } = setup({ symbolsLookup: false });
    const real = markets.find((m) => m.id === 'worldcoin-wld')!;
    state.extraRows = [{ ...real, id: 'fake-wld', name: 'Fake', market_cap: 10 }];
    await service.tick();
    expect(record(service, 'WLD')!.id).toBe('worldcoin-wld');
  });
});

describe('FundamentalsService refresh schedule', () => {
  it('refreshes every 30 minutes below 80 % of the cap', async () => {
    const { service, state } = setup();
    await service.tick();
    state.now += 10 * MIN;
    await service.tick();
    expect(state.calls).toHaveLength(1);
    state.now += 21 * MIN;
    await service.tick();
    expect(state.calls).toHaveLength(2);
    expect(state.calls[1]).toEqual({ path: '/coins/markets', params: { vs_currency: 'usd', ids: 'bitcoin,pepe,worldcoin-wld' } });
  });

  it('removes a record that fails the price guard on a refresh', async () => {
    const { service, state } = setup();
    await service.tick();
    state.futures.set('WLDUSDT_PERP', price('worldcoin-wld') * 2);
    state.now += 31 * MIN;
    await service.tick();
    expect(record(service, 'WLD')).toBeUndefined();
  });

  it('refreshes hourly from 80 % of the cap', async () => {
    const { service, state } = setup();
    await service.tick();
    state.used = 6800;
    state.now += 31 * MIN;
    await service.tick();
    expect(state.calls).toHaveLength(1);
    state.now += 30 * MIN;
    await service.tick();
    expect(state.calls).toHaveLength(2);
  });

  it('refreshes only the wanted coin from 90 % of the cap', async () => {
    const { service, state } = setup();
    await service.tick();
    state.used = 7600;
    service.want(['WLDUSDT_PERP']);
    await settle();
    const before = state.calls.length;
    state.now += 31 * MIN;
    await service.tick();
    expect(state.calls.slice(before)).toEqual([{ path: '/coins/markets', params: { vs_currency: 'usd', ids: 'worldcoin-wld' } }]);
    state.now += 10 * MIN;
    await service.tick();
    expect(state.calls).toHaveLength(before + 1);
  });

  it('refreshes both overview coins from 90 % of the cap', async () => {
    const { service, state } = setup();
    await service.tick();
    state.used = 7600;
    service.want(['WLDUSDT_PERP', 'BTCUSDT_PERP']);
    await settle();
    const before = state.calls.filter((c) => c.params.ids).length;
    state.now += 31 * MIN;
    await service.tick();
    expect(state.calls.filter((c) => c.params.ids).slice(before)).toEqual([{ path: '/coins/markets', params: { vs_currency: 'usd', ids: 'worldcoin-wld,bitcoin' } }]);
  });

  it('calls nothing at the cap', async () => {
    const { service, state } = setup();
    state.used = 8000;
    await service.tick();
    service.want(['WLDUSDT_PERP']);
    await settle();
    expect(state.calls).toHaveLength(0);
  });
});

describe('FundamentalsService website', () => {
  it('fetches the wanted coin’s page once and announces the record', async () => {
    const { service, state } = setup();
    await service.tick();
    service.want(['WLDUSDT_PERP']);
    await settle();
    const page = state.calls.filter((c) => c.path.startsWith('/coins/w'));
    expect(page).toEqual([
      {
        path: '/coins/worldcoin-wld',
        params: { localization: 'false', tickers: 'false', market_data: 'false', community_data: 'false', developer_data: 'false', sparkline: 'false' },
      },
    ]);
    expect(state.records.at(-1)).toMatchObject({ base: 'WLD', website: 'https://www.pepe.vip/', category: 'BNB Chain Ecosystem' });
    expect(record(service, 'WLD')).toMatchObject({ website: 'https://www.pepe.vip/', category: 'BNB Chain Ecosystem' });
    state.now += 29 * DAY;
    service.want(['WLDUSDT_PERP']);
    await settle();
    expect(state.calls.filter((c) => c.path.startsWith('/coins/w'))).toHaveLength(1);
    state.now += 2 * DAY;
    service.want(['WLDUSDT_PERP']);
    await settle();
    expect(state.calls.filter((c) => c.path.startsWith('/coins/w'))).toHaveLength(2);
  });

  it('fetches the page of each overview coin', async () => {
    const { service, state } = setup();
    await service.tick();
    service.want(['WLDUSDT_PERP', 'BTCUSDT_PERP']);
    await settle();
    await settle();
    expect(state.calls.filter((c) => c.path === '/coins/worldcoin-wld' || c.path === '/coins/bitcoin').map((c) => c.path)).toEqual(['/coins/worldcoin-wld', '/coins/bitcoin']);
    expect(record(service, 'BTC')!.website).toBe('https://www.pepe.vip/');
  });

  it.each([['javascript:alert(1)'], [''], ['not a url']])('stores no website for a homepage of %j', async (homepage) => {
    const { service, state } = setup();
    state.homepage = [homepage];
    await service.tick();
    service.want(['WLDUSDT_PERP']);
    await settle();
    expect(record(service, 'WLD')!.website).toBeNull();
  });

  it('fetches a wanted coin once it is mapped', async () => {
    const { service, state } = setup();
    service.want(['BTCUSDT_PERP']);
    await settle();
    expect(state.calls).toHaveLength(0);
    await service.tick();
    await settle();
    expect(state.calls.some((c) => c.path === '/coins/bitcoin')).toBe(true);
  });

  it('fetches at most 40 pages a day', async () => {
    const day = new Date(Date.UTC(2026, 10, 17, 12)).toISOString().slice(0, 10);
    const first = setup();
    await first.service.tick();
    const loaded = { ...(first.state.saved as object), siteDay: { day, count: 40 } };
    const { service, state } = setup({ load: loaded });
    service.want(['WLDUSDT_PERP']);
    await settle();
    expect(state.calls).toHaveLength(0);
  });
});

describe('FundamentalsService persistence', () => {
  it('saves what a new service restores, so a restart costs no call', async () => {
    const first = setup();
    await first.service.tick();
    first.service.want(['WLDUSDT_PERP']);
    await settle();
    const { service, state } = setup({ load: first.state.saved });
    await service.tick();
    expect(state.calls).toHaveLength(0);
    expect(bases(service)).toEqual(['1000PEPE', 'BTC', 'WLD']);
    expect(record(service, 'WLD')!.website).toBe('https://www.pepe.vip/');
  });

  it('starts empty from a broken file', async () => {
    const { service } = setup({ load: { records: 'x', map: 5 } });
    expect(service.table()).toEqual([]);
  });
});
