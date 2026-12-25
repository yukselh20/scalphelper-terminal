import { WORKSPACE_MAX_BYTES, defaultWorkspaceFile, type AlertEntry, validateWorkspaceFile, type BinanceStatus, type DepthReading, type Fundamentals, type Candle, type ChartPair, type ServerMsg, type SymbolInfo, type WorkspaceFile } from '@scalphelper/shared';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { AlertHistory } from './alertHistory';
import { AlertStore } from './alertStore';
import { OVERVIEW_CAP, VIEW_CAPS, buildApp, type ApiDeps } from './api';
import { OiLimitError } from './candleCache';
import type { KlineUpdate } from './feeds';
import { MarketStore } from './store';

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const candle = (t: number): Candle => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 });
const ORIGIN = 'http://127.0.0.1:5173';

function setup(options: { badAlertsFile?: boolean } = {}) {
  const dir = mkdtempSync(joinPath(tmpdir(), 'scalphelper-api-'));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  if (options.badAlertsFile) writeFileSync(joinPath(dir, 'alerts.json'), '{');
  let ruleIds = 0;
  const alertStore = new AlertStore({ dir, log: () => {}, newId: () => `r${++ruleIds}` });
  alertStore.load();
  const alertHistory = new AlertHistory({ dir, log: () => {}, counter: alertStore });
  alertHistory.load();
  const list = [sym('BTCUSDT_PERP'), sym('ETHUSDT_PERP'), sym('SOLUSDT_PERP')];
  const store = new MarketStore();
  store.setSymbols(list);
  store.takeDirty();
  const state = {
    candleCalls: [] as any[],
    oiCalls: [] as any[],
    pinned: [] as { charts: ChartPair[]; preload: ChartPair[] }[],
    fast: [] as string[][],
    reference: [] as { pinned?: string[]; fast?: string[] }[],
    failCandles: false,
    oiLimit: false,
    cache: 'miss' as 'hit' | 'miss' | 'stale',
    klineCb: (_: KlineUpdate) => {},
    statusCb: (_: BinanceStatus) => {},
    oiCb: (_id: string, _t: number, _oi: number) => {},
    workspace: defaultWorkspaceFile(() => `w${Math.random()}`) as WorkspaceFile,
    puts: [] as unknown[],
    ratioCalls: [] as any[],
    ratioLimit: false,
    depthCoins: [] as string[][],
    depthCb: (_id: string, _r: DepthReading) => {},
    spotCoins: [] as string[][],
    wanted: [] as string[],
    recordCb: (_r: Fundamentals) => {},
    table: [] as Fundamentals[],
    spotCb: (_id: string, _price: number | null) => {},
    spotLast: new Map<string, number | null>(),
  };
  const deps: ApiDeps = {
    symbols: { all: () => list, has: (id) => list.some((s) => s.id === id) },
    store,
    cache: {
      candles: async (id, tf, limit, lane) => {
        state.candleCalls.push([id, tf, limit, lane]);
        if (state.failCandles) throw new Error('binance down');
        return { data: [candle(0), candle(3600)], cache: state.cache, upstreamMs: state.cache === 'miss' ? 212.4 : 0 };
      },
      oiHistory: async (id, tf, lane, options) => {
        state.oiCalls.push([id, tf, lane, options]);
        if (state.oiLimit) throw new OiLimitError(42_000);
        return { data: [{ t: 0, oi: 5 }], cache: state.cache, upstreamMs: 0 };
      },
      setPinned: (charts, preload, reference) => {
        state.pinned.push({ charts, preload });
        state.reference.push({ pinned: reference });
      },
    },
    poller: {
      setFast: (ids, reference) => {
        state.fast.push(ids);
        state.reference.push({ fast: reference });
      },
      onFastOi: (cb) => (state.oiCb = cb),
    },
    stream: {
      onKline: (cb) => (state.klineCb = cb),
      onStatus: (cb) => (state.statusCb = cb),
      status: () => 'up',
    },
    health: () => ({
      ok: true,
      binance: { rest: true, ws: true },
      proxy: false,
      symbols: 3,
      oiWindowMin: 15,
      weight: { used: 984, limit: 2400 },
      oiHist: { used: 12, limit: 1000 },
      sweep: { targetSec: 30, actualSec: 30 },
    }),
    workspace: {
      get: () => state.workspace,
      put: (raw) => {
        state.puts.push(raw);
        const rev = (raw as WorkspaceFile).rev;
        if (rev !== state.workspace.rev) return { status: 409, file: state.workspace };
        state.workspace = { ...(raw as WorkspaceFile), rev: rev + 1 };
        return { status: 200, rev: rev + 1 };
      },
    },
    ratios: {
      series: async (id, kind, period, lane) => {
        state.ratioCalls.push([id, kind, period, lane]);
        if (state.ratioLimit) throw new OiLimitError(42_000);
        return { data: [{ t: 1, long: 0.6, short: 0.4 }], cache: 'miss', upstreamMs: 5 };
      },
    },
    depth: {
      setCoins: (ids) => state.depthCoins.push(ids),
      onReading: (cb) => (state.depthCb = cb),
    },
    spot: {
      setCoins: (ids) => state.spotCoins.push(ids),
      onPrice: (cb) =>
        (state.spotCb = (id, price) => {
          state.spotLast.set(id, price);
          cb(id, price);
        }),
      current: (id) => (state.spotLast.has(id) ? state.spotLast.get(id)! : undefined),
    },
    fundamentals: {
      table: () => state.table,
      want: (ids) => (state.wanted = [...ids]),
      onRecord: (cb) => (state.recordCb = cb),
    },
    funding: { samples: (id) => (id === 'BTCUSDT_PERP' ? [{ t: 60_000, rate: 0.01 }, { t: 120_000, rate: 0.012 }] : []) },
    alerts: {
      store: alertStore,
      history: alertHistory,
      status: () => [{ ruleId: 'setupLong', cooldowns: [], shortlist: [] }],
      ctx: () => ({ symbols: new Set(list.map((s) => s.id)), lists: new Set(['signals']) }),
    },
    flushMs: 0,
    allowedOrigins: [ORIGIN, 'http://localhost:5173'],
    ownHosts: ['127.0.0.1', 'localhost'],
  };
  return { deps, store, state, alertStore, alertHistory, app: buildApp(deps) };
}

let cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup = [];
});

async function listen(app: ReturnType<typeof buildApp>) {
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanup.push(() => app.close());
  return (app.server.address() as { port: number }).port;
}

async function join(port: number) {
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: ORIGIN });
  cleanup.push(() => client.terminate());
  const messages: ServerMsg[] = [];
  client.on('message', (raw) => messages.push(JSON.parse(raw.toString())));
  await new Promise((resolve, reject) => {
    client.once('open', resolve);
    client.once('error', reject);
  });
  const waitFor = async (check: () => boolean) => {
    const started = Date.now();
    while (!check()) {
      if (Date.now() - started > 2000) throw new Error(`timed out; got ${JSON.stringify(messages)}`);
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const settle = () => new Promise((r) => setTimeout(r, 40));
  await waitFor(() => messages.some((m) => m.type === 'watchlist'));
  const view = (charts: [string, string][], fast: string[] = [], preload: [string, string][] = []) =>
    client.send(JSON.stringify({ type: 'view', charts: charts.map(([symbol, interval]) => ({ symbol, interval })), fast, preload: preload.map(([symbol, interval]) => ({ symbol, interval })) }));
  return { client, messages, waitFor, settle, view };
}

async function connect(app: ReturnType<typeof buildApp>) {
  return join(await listen(app));
}

const P = (symbol: string, interval: string) => ({ symbol, interval });

describe('REST API', () => {
  it('serves health with the budget figures, and the symbol list', async () => {
    const { app } = setup();
    expect((await app.inject('/api/v1/health')).json()).toMatchObject({
      ok: true,
      symbols: 3,
      weight: { used: 984, limit: 2400 },
      oiHist: { used: 12, limit: 1000 },
      sweep: { targetSec: 30, actualSec: 30 },
    });
    const symbols = (await app.inject('/api/v1/symbols')).json();
    expect(symbols.map((s: SymbolInfo) => s.id)).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    expect(symbols[0]).toMatchObject({ kind: 'crypto', qtyDecimals: 0 });
  });

  it('serves candles from the cache with a default of 499 bars, in the active lane', async () => {
    const { app, state } = setup();
    const res = await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([candle(0), candle(3600)]);
    expect(state.candleCalls).toEqual([['BTCUSDT_PERP', '1h', 499, 'active']]);
  });

  it('says in Server-Timing whether Binance had to be asked', async () => {
    const { app, state } = setup();
    const miss = await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    expect(miss.headers['server-timing']).toBe('cache;desc=miss, upstream;dur=212');
    state.cache = 'hit';
    const hit = await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    expect(hit.headers['server-timing']).toBe('cache;desc=hit, upstream;dur=0');
    state.cache = 'stale';
    const oi = await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1h');
    expect(oi.headers['server-timing']).toBe('cache;desc=stale, upstream;dur=0');
  });

  it('caps the candle limit and runs background requests in the preload lane', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h&limit=99999');
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=4h&limit=1000&bg=1');
    expect(state.candleCalls.map((c) => [c[2], c[3]])).toEqual([[1500, 'active'], [1000, 'preload']]);
  });

  it('serves OI history from the cache', async () => {
    const { app, state } = setup();
    const res = await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.json()).toEqual([{ t: 0, oi: 5 }]);
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '1h', 'active', { afterDeepen: false }]]);
  });

  it('asks for unfilled OI points with raw=1', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=4h&lane=preload&raw=1');
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '4h', 'preload', { afterDeepen: false, raw: true }]]);
  });

  it('marks the OI read that follows a deepening (bg=1)', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=5m&bg=1');
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '5m', 'active', { afterDeepen: true }]]);
  });

  it('answers 503 with a retry time when the OI-history limit leaves no room', async () => {
    const { app, state } = setup();
    state.oiLimit = true;
    const res = await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'OI history waiting for Binance limit', retryInMs: 42_000 });
  });

  it.each([
    '/api/v1/candles?symbol=NOPEUSDT_PERP&interval=1h',
    '/api/v1/candles?symbol=BTCUSDT_PERP&interval=1M',
    '/api/v1/candles?symbol=BTCUSDT_PERP&interval=2h',
    '/api/v1/candles?interval=1h',
    '/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h&limit=abc',
    '/api/v1/oi-history?symbol=BTCUSDT_PERP',
    '/api/v1/oi-history?symbol=x&interval=1h',
  ])('rejects %s with 400', async (url) => {
    const { app, state } = setup();
    const res = await app.inject(url);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBeTruthy();
    expect(state.candleCalls).toHaveLength(0);
  });

  it('answers 503 while the symbol list has not loaded yet', async () => {
    const { deps, state } = setup();
    const app = buildApp({ ...deps, symbols: { all: () => [], has: () => false } });
    const res = await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toContain('still loading');
    expect((await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1h')).statusCode).toBe(503);
    expect(state.candleCalls).toHaveLength(0);
  });

  it('answers 502 when Binance fails', async () => {
    const { app, state } = setup();
    state.failCandles = true;
    const res = await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toContain('binance down');
  });
});

describe('funding-trend route', () => {
  it('returns the samples of the symbol, oldest first', async () => {
    const { app } = setup();
    const res = await app.inject('/api/v1/funding-trend?symbol=BTCUSDT_PERP');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ t: 60_000, rate: 0.01 }, { t: 120_000, rate: 0.012 }]);
  });

  it('returns an empty list for an empty ring', async () => {
    const { app } = setup();
    expect((await app.inject('/api/v1/funding-trend?symbol=ETHUSDT_PERP')).json()).toEqual([]);
  });

  it('rejects an unknown symbol with 400', async () => {
    const { app } = setup();
    expect((await app.inject('/api/v1/funding-trend?symbol=NOPEUSDT_PERP')).statusCode).toBe(400);
  });
});

describe('ratio route', () => {
  it('serves a ratio series, always in the preload lane', async () => {
    const { app, state } = setup();
    const res = await app.inject('/api/v1/ratio?symbol=BTCUSDT_PERP&kind=longShort&period=5m&lane=active');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ t: 1, long: 0.6, short: 0.4 }]);
    await app.inject('/api/v1/ratio?symbol=ETHUSDT_PERP&kind=topTraders&period=1h');
    await app.inject('/api/v1/ratio?symbol=ETHUSDT_PERP&kind=exposure&period=5m');
    expect(state.ratioCalls).toEqual([
      ['BTCUSDT_PERP', 'longShort', '5m', 'preload'],
      ['ETHUSDT_PERP', 'topTraders', '1h', 'preload'],
      ['ETHUSDT_PERP', 'exposure', '5m', 'preload'],
    ]);
  });

  it.each([
    '/api/v1/ratio?symbol=BTCUSDT_PERP&kind=foo&period=5m',
    '/api/v1/ratio?symbol=BTCUSDT_PERP&kind=longShort&period=4h',
    '/api/v1/ratio?symbol=BTCUSDT_PERP&kind=exposure&period=1h',
    '/api/v1/ratio?symbol=NOPEUSDT_PERP&kind=longShort&period=5m',
    '/api/v1/ratio?kind=longShort&period=5m',
  ])('rejects %s with 400', async (url) => {
    const { app, state } = setup();
    const res = await app.inject(url);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBeTruthy();
    expect(state.ratioCalls).toHaveLength(0);
  });

  it('answers 503 with retryInMs at the limit', async () => {
    const { app, state } = setup();
    state.ratioLimit = true;
    const res = await app.inject('/api/v1/ratio?symbol=BTCUSDT_PERP&kind=longShort&period=5m');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'OI history waiting for Binance limit', retryInMs: 42_000 });
  });
});

describe('workspace routes', () => {
  const put = (app: ReturnType<typeof buildApp>, body: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
    app.inject({ method: 'PUT', url: '/api/v1/workspace', headers: { 'content-type': 'application/json', ...headers }, payload: typeof body === 'string' ? body : JSON.stringify(body) });

  it('serves the workspace and stores a PUT, answering with the new rev', async () => {
    const { app, state } = setup();
    const got = await app.inject({ url: '/api/v1/workspace' });
    expect(got.statusCode).toBe(200);
    expect(got.json()).toEqual(JSON.parse(JSON.stringify(state.workspace)));
    const res = await put(app, { ...(got.json() as object), activeListId: 'signals' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ rev: 1 });
    expect((await app.inject({ url: '/api/v1/workspace' })).json()).toMatchObject({ rev: 1, activeListId: 'signals' });
  });

  it('passes the store answer through: 409 with the current file, 400 and 500 with the error', async () => {
    const { app, deps } = setup();
    const stale = await put(app, { rev: 7 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ version: 2, rev: 0 });
    deps.workspace.put = () => ({ status: 400, error: 'rev: not a whole number of 0 or more' });
    const invalid = await put(app, { rev: 'x' });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toEqual({ error: 'rev: not a whole number of 0 or more' });
    deps.workspace.put = () => ({ status: 500, error: 'Could not write the workspace file' });
    const failed = await put(app, { rev: 0 });
    expect(failed.statusCode).toBe(500);
    expect(failed.json()).toEqual({ error: 'Could not write the workspace file' });
  });

  it('refuses a PUT without Origin, with a foreign Origin or a foreign Host, without calling the store', async () => {
    const { app, state } = setup();
    const body = JSON.parse(JSON.stringify(state.workspace));
    expect((await put(app, body, {})).statusCode).toBe(403);
    expect((await put(app, body, { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await put(app, body, { origin: ORIGIN, host: 'evil.example:8787' })).statusCode).toBe(403);
    expect(state.puts).toEqual([]);
  });

  it('lets the largest file the validator accepts through the body limit, with any rev', async () => {
    const { app, state } = setup();
    const file = JSON.parse(JSON.stringify(state.workspace)) as WorkspaceFile;
    const largest = { ...file, rev: Number.MAX_SAFE_INTEGER, layouts: file.layouts.map((l) => ({ ...l, state: { ...l.state, dock: { pad: '' } } })) };
    const body = () => JSON.stringify(largest);
    (largest.layouts[0]!.state.dock as { pad: string }).pad = 'x'.repeat(WORKSPACE_MAX_BYTES - Buffer.byteLength(body()));
    expect(Buffer.byteLength(body())).toBe(WORKSPACE_MAX_BYTES);
    expect(validateWorkspaceFile(largest).ok).toBe(true);
    const res = await put(app, body());
    expect(res.statusCode).not.toBe(413);
    expect(state.puts).toHaveLength(1);
  });

  it('refuses a body over 1 MB, and one that is not JSON, without calling the store', async () => {
    const { app, state } = setup();
    const big = JSON.stringify({ rev: 0, padding: 'x'.repeat(1_100_000) });
    expect((await put(app, big)).statusCode).toBe(413);
    expect((await put(app, '{"rev": 0,')).statusCode).toBe(400);
    const text = await app.inject({ method: 'PUT', url: '/api/v1/workspace', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, payload: 'hello' });
    expect(text.statusCode).toBe(415);
    expect(state.puts).toEqual([]);
  });
});

describe('reference lane', () => {
  it('runs candle and OI-history requests with lane=reference in the reference lane', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1d&lane=reference');
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1d&lane=reference');
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1d&lane=reference&bg=1&limit=1000');
    expect(state.candleCalls).toEqual([
      ['BTCUSDT_PERP', '1d', 499, 'reference'],
      ['BTCUSDT_PERP', '1d', 1000, 'preload'],
    ]);
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '1d', 'reference', { afterDeepen: false }]]);
  });

  it('runs an OI-history request with lane=preload in the preload lane', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=4h&lane=preload');
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '4h', 'preload', { afterDeepen: false }]]);
  });

  it('still uses the active lane with no lane, and the reference lane with lane=reference', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=4h');
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=4h&lane=reference');
    await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=4h&lane=sweep');
    expect(state.oiCalls.map((c) => c[2])).toEqual(['active', 'reference', 'active']);
  });

  it('answers 503 with retryInMs when the preload lane is at its ceiling', async () => {
    const { app, state } = setup();
    state.oiLimit = true;
    const res = await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=4h&lane=preload');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'OI history waiting for Binance limit', retryInMs: 42_000 });
    expect(state.oiCalls.map((c) => c[2])).toEqual(['preload']);
  });

  it('ignores any other lane value', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1d&lane=sweep');
    expect(state.candleCalls).toEqual([['BTCUSDT_PERP', '1d', 499, 'active']]);
  });
});

describe('REST origin check', () => {
  it('refuses another site without touching Binance', async () => {
    const { app, state } = setup();
    const res = await app.inject({ url: '/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h', headers: { origin: 'https://evil.example' } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'Origin not allowed' });
    const img = await app.inject({ url: '/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1h', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(img.statusCode).toBe(403);
    expect(state.candleCalls).toEqual([]);
    expect(state.oiCalls).toEqual([]);
  });

  it('refuses a foreign Host on every route', async () => {
    const { app } = setup();
    for (const url of ['/api/v1/health', '/api/v1/symbols', '/api/v1/nope']) {
      expect((await app.inject({ url, headers: { host: 'evil.example:8787' } })).statusCode, url).toBe(403);
    }
  });

  it('serves the web app and non-browser clients', async () => {
    const { app } = setup();
    expect((await app.inject({ url: '/api/v1/health', headers: { host: '127.0.0.1:5173', 'sec-fetch-site': 'same-origin' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/health', headers: { host: '127.0.0.1:8787', origin: 'http://localhost:5173' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/v1/health', headers: { host: '127.0.0.1:8787' } })).statusCode).toBe(200);
  });
});

describe('WebSocket /ws', () => {
  it('sends status and a full snapshot on connect', async () => {
    const { app } = setup();
    const { messages } = await connect(app);
    expect(messages[0]).toEqual({ type: 'status', binance: 'up' });
    const snapshot = messages.find((m) => m.type === 'watchlist')!;
    expect(snapshot).toMatchObject({ snapshot: true });
    expect((snapshot as any).rows.map((r: any) => r.id)).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
  });

  it('sends only changed rows, in one message per flush', async () => {
    const { app, store } = setup();
    const { messages, waitFor, settle } = await connect(app);
    const before = messages.length;
    store.applyTicker('ETHUSDT_PERP', { price: 2510, chgPct: 1, volUsd: 5 });
    store.applyOi('ETHUSDT_PERP', 3);
    app.flush();
    await waitFor(() => messages.length > before);
    await settle();
    const updates = messages.slice(before);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ type: 'watchlist', snapshot: false });
    expect((updates[0] as any).rows).toHaveLength(1);
    expect((updates[0] as any).rows[0]).toMatchObject({ id: 'ETHUSDT_PERP', price: 2510 });
  });

  it('sends nothing on a flush with no changes', async () => {
    const { app } = setup();
    const { messages, settle } = await connect(app);
    const before = messages.length;
    app.flush();
    await settle();
    expect(messages).toHaveLength(before);
  });

  it('sends a fresh snapshot when a symbol is removed', async () => {
    const { app, store } = setup();
    const { messages, waitFor } = await connect(app);
    const before = messages.length;
    store.setSymbols([sym('BTCUSDT_PERP')]);
    app.flush();
    await waitFor(() => messages.length > before);
    expect(messages.at(-1)).toMatchObject({ type: 'watchlist', snapshot: true });
    expect((messages.at(-1) as any).rows).toHaveLength(1);
  });

  it('forwards Binance status changes', async () => {
    const { app, state } = setup();
    const { messages, waitFor } = await connect(app);
    state.statusCb('reconnecting');
    await waitFor(() => messages.at(-1)?.type === 'status');
    expect(messages.at(-1)).toEqual({ type: 'status', binance: 'reconnecting' });
  });
});

describe('view message', () => {
  it('pins charts and preload in the cache, sets the fast OI poll, and forwards only matching klines and OI', async () => {
    const { app, state } = setup();
    const { messages, waitFor, settle, view } = await connect(app);
    view([['ETHUSDT_PERP', '1mo'], ['ETHUSDT_PERP', '5m']], ['ETHUSDT_PERP'], [['SOLUSDT_PERP', '5m']]);
    await waitFor(() => state.pinned.length === 1);
    expect(state.pinned[0]).toEqual({ charts: [P('ETHUSDT_PERP', '1mo'), P('ETHUSDT_PERP', '5m')], preload: [P('SOLUSDT_PERP', '5m')] });
    expect(state.fast.at(-1)).toEqual(['ETHUSDT_PERP']);

    const before = messages.length;
    state.klineCb({ symbolId: 'BTCUSDT_PERP', interval: '1mo', bar: candle(1), closed: false });
    state.klineCb({ symbolId: 'ETHUSDT_PERP', interval: '1m', bar: candle(2), closed: false });
    state.klineCb({ symbolId: 'SOLUSDT_PERP', interval: '5m', bar: candle(2), closed: false }); // preload: nothing is pushed
    state.oiCb('BTCUSDT_PERP', 111, 9);
    state.klineCb({ symbolId: 'ETHUSDT_PERP', interval: '1mo', bar: candle(3), closed: false });
    state.klineCb({ symbolId: 'ETHUSDT_PERP', interval: '5m', bar: candle(4), closed: false });
    state.oiCb('ETHUSDT_PERP', 222, 7);
    await waitFor(() => messages.length >= before + 3);
    await settle();
    expect(messages.slice(before)).toEqual([
      { type: 'kline', symbol: 'ETHUSDT_PERP', interval: '1mo', bar: candle(3) },
      { type: 'kline', symbol: 'ETHUSDT_PERP', interval: '5m', bar: candle(4) },
      { type: 'oi', symbol: 'ETHUSDT_PERP', t: 222, oi: 7 },
    ]);
  });

  it('names the symbols that only reference panels show, across windows', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    const send = (client: typeof a, active: string, reference: string[]) =>
      client.client.send(JSON.stringify({ type: 'view', charts: [P(active, '5m'), ...reference.map((r) => P(r, '1d'))], fast: [active, ...reference], preload: [], reference }));
    send(a, 'ETHUSDT_PERP', ['BTCUSDT_PERP', 'SOLUSDT_PERP']);
    await a.waitFor(() => state.pinned.length === 1);
    expect(state.reference.slice(-2)).toEqual([{ pinned: ['BTCUSDT_PERP', 'SOLUSDT_PERP'] }, { fast: ['BTCUSDT_PERP', 'SOLUSDT_PERP'] }]);
    // Window B is stepping through SOL: SOL is an active coin again.
    send(b, 'SOLUSDT_PERP', []);
    await b.waitFor(() => state.pinned.length === 2);
    expect(state.reference.slice(-2)).toEqual([{ pinned: ['BTCUSDT_PERP'] }, { fast: ['BTCUSDT_PERP'] }]);
  });

  it('replaces the previous view of the same client', async () => {
    const { app, state } = setup();
    const { waitFor, view } = await connect(app);
    view([['BTCUSDT_PERP', '1m']], ['BTCUSDT_PERP']);
    view([['ETHUSDT_PERP', '1m']], ['ETHUSDT_PERP']);
    await waitFor(() => state.pinned.length === 2);
    expect(state.pinned.at(-1)).toEqual({ charts: [P('ETHUSDT_PERP', '1m')], preload: [] });
    expect(state.fast.at(-1)).toEqual(['ETHUSDT_PERP']);
  });

  it('drops unknown entries, names them in one error, and applies the rest', async () => {
    const { app, state } = setup();
    const { messages, waitFor, view } = await connect(app);
    view([['NOPEUSDT_PERP', '1h'], ['BTCUSDT_PERP', '2h'], ['BTCUSDT_PERP', '1h']], ['XUSDT_PERP', 'BTCUSDT_PERP'], [['ETHUSDT_PERP', '1M']]);
    await waitFor(() => messages.some((m) => m.type === 'error'));
    expect(state.pinned.at(-1)).toEqual({ charts: [P('BTCUSDT_PERP', '1h')], preload: [] });
    expect(state.fast.at(-1)).toEqual(['BTCUSDT_PERP']);
    const errors = messages.filter((m) => m.type === 'error') as { message: string }[];
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toBe('Ignored 4 unknown view entries: chart NOPEUSDT_PERP/1h, chart BTCUSDT_PERP/2h, preload ETHUSDT_PERP/1M, fast XUSDT_PERP');
  });

  it('caps what one client may ask for and ignores duplicates', async () => {
    const { app, state } = setup();
    const { waitFor, view } = await connect(app);
    const tfs = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w', '1mo'];
    const all = ['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP'].flatMap((s) => tfs.map((tf) => [s, tf] as [string, string]));
    view([...all, ...all], ['BTCUSDT_PERP', 'BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP'], all);
    await waitFor(() => state.pinned.length === 1);
    expect(state.pinned[0]!.charts).toHaveLength(27); // 27 distinct pairs, under the cap of 32
    expect(state.fast[0]).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP', 'SOLUSDT_PERP']);
    expect(VIEW_CAPS).toEqual({ charts: 32, fast: 4, preload: 200 });
  });

  it('takes the union of all clients, each getting only its own messages, and releases a client that leaves', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    a.view([['BTCUSDT_PERP', '1m']], ['BTCUSDT_PERP'], [['SOLUSDT_PERP', '1m'], ['SOLUSDT_PERP', '5m']]);
    await a.waitFor(() => state.pinned.length === 1);
    b.view([['ETHUSDT_PERP', '1m']], ['ETHUSDT_PERP'], [['SOLUSDT_PERP', '4h']]);
    await b.waitFor(() => state.pinned.length === 2);
    expect(state.pinned.at(-1)).toEqual({
      charts: [P('BTCUSDT_PERP', '1m'), P('ETHUSDT_PERP', '1m')],
      // Taken in turns, so each window keeps its most important pairs when the cache has to cut.
      preload: [P('SOLUSDT_PERP', '1m'), P('SOLUSDT_PERP', '4h'), P('SOLUSDT_PERP', '5m')],
    });
    expect(state.fast.at(-1)).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP']);

    const [beforeA, beforeB] = [a.messages.length, b.messages.length];
    state.klineCb({ symbolId: 'BTCUSDT_PERP', interval: '1m', bar: candle(1), closed: false });
    state.oiCb('ETHUSDT_PERP', 5, 6);
    await a.waitFor(() => a.messages.length > beforeA);
    await b.waitFor(() => b.messages.length > beforeB);
    await a.settle();
    expect(a.messages.slice(beforeA)).toEqual([{ type: 'kline', symbol: 'BTCUSDT_PERP', interval: '1m', bar: candle(1) }]);
    expect(b.messages.slice(beforeB)).toEqual([{ type: 'oi', symbol: 'ETHUSDT_PERP', t: 5, oi: 6 }]);

    a.client.close();
    await b.waitFor(() => state.pinned.length === 3);
    expect(state.pinned.at(-1)).toEqual({ charts: [P('ETHUSDT_PERP', '1m')], preload: [P('SOLUSDT_PERP', '4h')] });
    expect(state.fast.at(-1)).toEqual(['ETHUSDT_PERP']);
  });

  it('survives garbage, unknown message types (including the old watch) and malformed views', async () => {
    const { app, state } = setup();
    const { client, messages, waitFor, view } = await connect(app);
    client.send('not json at all');
    client.send(JSON.stringify({ type: 'explode' }));
    client.send(JSON.stringify({ type: 'watch', symbol: 'BTCUSDT_PERP', interval: '1h' }));
    client.send(JSON.stringify(null));
    client.send(JSON.stringify({ type: 'view', charts: 'BTCUSDT_PERP' }));
    client.send(JSON.stringify({ type: 'view', charts: [null, 5, {}], fast: [null, {}], preload: [] }));
    view([['BTCUSDT_PERP', '5m']]);
    // The replies travel back on their own: the server's state can be there before they are.
    await waitFor(() => state.pinned.length === 2 && messages.filter((m) => m.type === 'error').length >= 6);
    expect(state.pinned.at(-1)).toEqual({ charts: [P('BTCUSDT_PERP', '5m')], preload: [] });
    expect(messages.filter((m) => m.type === 'error')).toHaveLength(6);
    expect(client.readyState).toBe(WebSocket.OPEN);
  });
});

describe('WebSocket origin check', () => {
  async function attempt(origin: string | undefined, options: { allowed?: string[]; path?: string; host?: string } = {}) {
    const { deps, state } = setup();
    const app = buildApp(options.allowed ? { ...deps, allowedOrigins: options.allowed } : deps);
    const port = await listen(app);
    const client = new WebSocket(`ws://127.0.0.1:${port}${options.path ?? '/ws'}`, { ...(origin ? { origin } : {}), ...(options.host ? { headers: { host: options.host } } : {}) });
    cleanup.push(() => client.terminate());
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`));
      client.once('error', (err) => resolve(`error ${err.message}`));
    });
    return { outcome, state };
  }

  it.each([ORIGIN, 'http://localhost:5173'])('accepts the local web app at %s', async (origin) => {
    expect((await attempt(origin)).outcome).toBe('open');
  });

  it.each(['https://evil.example', 'http://127.0.0.1:9999', 'http://localhost:5173.evil.example', 'null'])('refuses a page from %s', async (origin) => {
    expect((await attempt(origin)).outcome).toBe('http 403');
  });

  it('refuses a connection that sends no Origin header', async () => {
    expect((await attempt(undefined)).outcome).toBe('http 403');
  });

  it('refuses a foreign Host even with an allowed Origin', async () => {
    expect((await attempt(ORIGIN, { host: 'evil.example' })).outcome).toBe('http 403');
  });

  it.each(['/%77s', '/w%73', '/ws?x=1', '/ws/', '/nope', '/api/v1/health'])('refuses a disallowed origin on the path spelling %s', async (path) => {
    expect((await attempt('https://evil.example', { path })).outcome).not.toBe('open');
  });

  it('uses the configured list', async () => {
    expect((await attempt('http://127.0.0.1:3000', { allowed: ['http://127.0.0.1:3000'] })).outcome).toBe('open');
    expect((await attempt(ORIGIN, { allowed: ['http://127.0.0.1:3000'] })).outcome).toBe('http 403');
  });

  it('does not register a refused connection as a client', async () => {
    const { state } = await attempt('https://evil.example');
    expect(state.pinned).toEqual([]);
    expect(state.fast).toEqual([]);
  });
});

describe('overview coin', () => {
  const overviewView = (client: WebSocket, symbol: string, overview?: unknown) =>
    client.send(JSON.stringify({ type: 'view', charts: [P(symbol, '5m')], fast: [symbol], preload: [], ...(overview === undefined ? {} : { overview }) }));
  const reading: DepthReading = { t: 1, bidPct: 59.9, avgBidPct: 58, bandPct: 1 };

  it('hands the overview coin to the depth feed', async () => {
    const { app, state } = setup();
    const { client, waitFor } = await connect(app);
    overviewView(client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await waitFor(() => state.depthCoins.length > 0 && state.depthCoins.at(-1)!.length === 1);
    expect(state.depthCoins.at(-1)).toEqual(['ETHUSDT_PERP']);
  });

  it('ignores an unknown overview coin without an error message', async () => {
    const { app, state } = setup();
    const { client, messages, waitFor, settle } = await connect(app);
    overviewView(client, 'ETHUSDT_PERP', 'NOPEUSDT_PERP');
    await waitFor(() => state.pinned.length === 1);
    await settle();
    expect(state.depthCoins.at(-1)).toEqual([]);
    expect(messages.some((m) => m.type === 'error')).toBe(false);
  });

  it('merges windows naming the same coin, and caps the list', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    const c = await join(port);
    overviewView(a.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await a.waitFor(() => state.pinned.length === 1);
    overviewView(b.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await b.waitFor(() => state.pinned.length === 2);
    expect(state.depthCoins.at(-1)).toEqual(['ETHUSDT_PERP']);
    overviewView(b.client, 'SOLUSDT_PERP', 'SOLUSDT_PERP');
    overviewView(c.client, 'BTCUSDT_PERP', 'BTCUSDT_PERP');
    await c.waitFor(() => state.pinned.length === 4);
    expect(OVERVIEW_CAP).toBe(2);
    expect(state.depthCoins.at(-1)).toEqual(['ETHUSDT_PERP', 'SOLUSDT_PERP']);
  });

  it('sends a reading only to the windows showing that coin', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    overviewView(a.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await a.waitFor(() => state.pinned.length === 1);
    overviewView(b.client, 'SOLUSDT_PERP', 'SOLUSDT_PERP');
    await b.waitFor(() => state.pinned.length === 2);
    const beforeB = b.messages.length;
    state.depthCb('ETHUSDT_PERP', reading);
    await a.waitFor(() => a.messages.some((m) => m.type === 'depth'));
    await b.settle();
    expect(a.messages.filter((m) => m.type === 'depth')).toEqual([{ type: 'depth', symbol: 'ETHUSDT_PERP', ...reading }]);
    expect(b.messages.slice(beforeB).some((m) => m.type === 'depth')).toBe(false);
  });

  it('gives the spot poller the same coins, and sends a spot price only to the matching window', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    overviewView(a.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await a.waitFor(() => state.pinned.length === 1);
    overviewView(b.client, 'SOLUSDT_PERP', 'SOLUSDT_PERP');
    await b.waitFor(() => state.pinned.length === 2);
    expect(state.spotCoins.at(-1)).toEqual(state.depthCoins.at(-1));
    expect(state.spotCoins.at(-1)).toEqual(['ETHUSDT_PERP', 'SOLUSDT_PERP']);
    const beforeA = a.messages.length;
    state.spotCb('SOLUSDT_PERP', 150.5);
    await b.waitFor(() => b.messages.some((m) => m.type === 'spot'));
    await a.settle();
    expect(b.messages.filter((m) => m.type === 'spot')).toEqual([{ type: 'spot', symbol: 'SOLUSDT_PERP', price: 150.5 }]);
    expect(a.messages.slice(beforeA).some((m) => m.type === 'spot')).toBe(false);
  });

  it('sends a window that turns to a coin already served its last spot value at once, null included', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    overviewView(a.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await a.waitFor(() => state.pinned.length === 1);
    state.spotCb('ETHUSDT_PERP', null);
    await a.waitFor(() => a.messages.some((m) => m.type === 'spot'));
    overviewView(b.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await b.waitFor(() => b.messages.some((m) => m.type === 'spot'));
    expect(b.messages.filter((m) => m.type === 'spot')).toEqual([{ type: 'spot', symbol: 'ETHUSDT_PERP', price: null }]);
    // The same view again sends nothing more.
    overviewView(b.client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await b.waitFor(() => state.pinned.length === 3);
    await b.settle();
    expect(b.messages.filter((m) => m.type === 'spot')).toHaveLength(1);
    expect(a.messages.filter((m) => m.type === 'spot')).toHaveLength(1);
  });

  it('releases the coin when its window closes', async () => {
    const { app, state } = setup();
    const { client, waitFor } = await connect(app);
    overviewView(client, 'ETHUSDT_PERP', 'ETHUSDT_PERP');
    await waitFor(() => state.depthCoins.at(-1)?.length === 1);
    client.close();
    await waitFor(() => state.depthCoins.at(-1)?.length === 0);
    expect(state.depthCoins.at(-1)).toEqual([]);
  });
});

describe('fundamentals', () => {
  const KEY = 'SECRET123';
  const rec = (base: string): Fundamentals => ({
    base,
    id: base.toLowerCase(),
    name: base,
    category: null,
    website: 'https://example.test/',
    marketCap: 1,
    marketCapChgPct: null,
    volume24h: 2,
    circulating: null,
    total: null,
    max: null,
    fdv: null,
    updatedAt: 5,
  });

  it('serves the table', async () => {
    const { app, state } = setup();
    state.table = [rec('BTC'), rec('ETH')];
    const res = await app.inject('/api/v1/fundamentals');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([rec('BTC'), rec('ETH')]);
    expect(res.body).not.toContain(KEY);
    expect((await app.inject('/api/v1/health')).body).not.toContain(KEY);
  });

  it('wants both overview coins at once when two windows show different coins', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    a.client.send(JSON.stringify({ type: 'view', charts: [], fast: [], preload: [], overview: 'ETHUSDT_PERP' }));
    await a.waitFor(() => state.wanted.includes('ETHUSDT_PERP'));
    b.client.send(JSON.stringify({ type: 'view', charts: [], fast: [], preload: [], overview: 'BTCUSDT_PERP' }));
    await b.waitFor(() => state.wanted.includes('BTCUSDT_PERP'));
    expect([...state.wanted].sort()).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
  });

  it('asks for the website of each overview coin, and sends a new record to every window', async () => {
    const { app, state } = setup();
    const port = await listen(app);
    const a = await join(port);
    const b = await join(port);
    a.client.send(JSON.stringify({ type: 'view', charts: [], fast: [], preload: [], overview: 'ETHUSDT_PERP' }));
    await a.waitFor(() => state.wanted.includes('ETHUSDT_PERP'));
    state.recordCb(rec('ETH'));
    await a.waitFor(() => a.messages.some((m) => m.type === 'fundamentals'));
    await b.waitFor(() => b.messages.some((m) => m.type === 'fundamentals'));
    const message = b.messages.find((m) => m.type === 'fundamentals')!;
    expect(message).toEqual({ type: 'fundamentals', record: rec('ETH') });
    expect(JSON.stringify(message)).not.toContain(KEY);
  });
});

const alertEntry = (patch: Partial<AlertEntry> = {}): Omit<AlertEntry, 'seq'> => ({
  t: 1,
  ruleId: 'r1',
  ruleName: 'Price',
  kind: 'price',
  symbol: 'BTCUSDT_PERP',
  title: 'BTCUSDT 100.00 crossed 99.00 ↑',
  silent: false,
  delivered: true,
  ...patch,
});
const priceRule = (level = 99) => ({ kind: 'price', scope: { kind: 'coin', symbol: 'BTCUSDT_PERP' }, params: { level } });

describe('alert routes', () => {
  const send = (app: ReturnType<typeof buildApp>, method: 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = { origin: ORIGIN }) =>
    app.inject({ method, url, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { payload: JSON.stringify(body) } : {}) });

  it('GET answers rules, rev, live status and no notices', async () => {
    const { app } = setup();
    const res = await app.inject({ url: '/api/v1/alerts' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rev: 0, status: [{ ruleId: 'setupLong' }], notices: [] });
    expect(res.json().rules.map((r: { id: string }) => r.id)).toEqual(['setupLong', 'setupShort']);
  });

  it('GET lists an unreadable alerts file and a history write error as notices', async () => {
    const { app, alertHistory } = setup({ badAlertsFile: true });
    alertHistory.writeError = () => 'alert history could not be saved: EACCES';
    const notices = (await app.inject({ url: '/api/v1/alerts' })).json().notices;
    expect(notices).toHaveLength(2);
    expect(notices[0]).toMatch(/^alerts\.json could not be read/);
    expect(notices[1]).toBe('alert history could not be saved: EACCES');
  });

  it('POST creates (200 with the rule) or refuses (400 with the reason)', async () => {
    const { app } = setup();
    const ok = await send(app, 'POST', '/api/v1/alerts', priceRule());
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ id: 'r1', kind: 'price' });
    const bad = await send(app, 'POST', '/api/v1/alerts', { kind: 'oiChange', scope: { kind: 'market', market: 'crypto' }, params: { windowMin: 61 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'Window (minutes): 5 to 60' });
  });

  it('a cross-site page gets 403; a body that is not JSON 415', async () => {
    const { app, alertStore } = setup();
    expect((await send(app, 'POST', '/api/v1/alerts', priceRule(), { origin: 'https://evil.example' })).statusCode).toBe(403);
    const text = await app.inject({ method: 'POST', url: '/api/v1/alerts', headers: { origin: ORIGIN, 'content-type': 'text/plain' }, payload: 'x' });
    expect(text.statusCode).toBe(415);
    expect(alertStore.rules()).toHaveLength(2);
  });

  it('PUT replaces (200), unknown id 404, bad rule 400', async () => {
    const { app } = setup();
    const created = (await send(app, 'POST', '/api/v1/alerts', priceRule())).json();
    const moved = await send(app, 'PUT', `/api/v1/alerts/${created.id}`, { ...created, params: { level: 101, direction: 'down', repeat: false } });
    expect(moved.statusCode).toBe(200);
    expect(moved.json()).toMatchObject({ id: created.id, params: { level: 101, direction: 'down' } });
    expect((await send(app, 'PUT', '/api/v1/alerts/nope', priceRule())).statusCode).toBe(404);
    expect((await send(app, 'PUT', `/api/v1/alerts/${created.id}`, { ...created, params: { level: -1 } })).statusCode).toBe(400);
  });

  it('DELETE: 200, setup rules 400, unknown 404', async () => {
    const { app } = setup();
    const created = (await send(app, 'POST', '/api/v1/alerts', priceRule())).json();
    expect((await send(app, 'DELETE', `/api/v1/alerts/${created.id}`)).statusCode).toBe(200);
    const setupRule = await send(app, 'DELETE', '/api/v1/alerts/setupLong');
    expect(setupRule.statusCode).toBe(400);
    expect(setupRule.json().error).toMatch(/setup/);
    expect((await send(app, 'DELETE', '/api/v1/alerts/nope')).statusCode).toBe(404);
  });

  it('POST import answers what was added, replaced and refused', async () => {
    const { app } = setup();
    const res = await send(app, 'POST', '/api/v1/alerts/import', { format: 'scalphelper-alerts', version: 1, rules: [priceRule(), { ...priceRule(), scope: { kind: 'list', listId: 'x' } }] });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ added: ['r1'], replaced: [], refused: [{ error: "unknown list 'x'" }] });
  });

  it('GET history pages newest first; limit 1–100', async () => {
    const { app, alertHistory } = setup();
    for (let i = 0; i < 5; i++) alertHistory.append(alertEntry());
    expect((await app.inject({ url: '/api/v1/alerts/history' })).json().map((e: AlertEntry) => e.seq)).toEqual([5, 4, 3, 2, 1]);
    expect((await app.inject({ url: '/api/v1/alerts/history?before=4&limit=2' })).json().map((e: AlertEntry) => e.seq)).toEqual([3, 2]);
    expect((await app.inject({ url: '/api/v1/alerts/history?limit=0' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/alerts/history?limit=101' })).statusCode).toBe(400);
    expect((await app.inject({ url: '/api/v1/alerts/history?before=x' })).statusCode).toBe(400);
  });

  it('POST ack stores the seq; a bad one is 400', async () => {
    const { app, alertStore } = setup();
    alertStore.setLastSeq(7);
    expect((await send(app, 'POST', '/api/v1/alerts/ack', { seq: 7 })).statusCode).toBe(200);
    expect(alertStore.ackSeq()).toBe(7);
    expect((await send(app, 'POST', '/api/v1/alerts/ack', { seq: 'x' })).statusCode).toBe(400);
  });
});

describe('alert messages', () => {
  it('a window that connects gets alertMissed with only undelivered, loud, unacknowledged entries', async () => {
    const { app, alertHistory, alertStore } = setup();
    alertHistory.append(alertEntry({ delivered: false })); // 1: acknowledged
    alertHistory.append(alertEntry({ delivered: true })); // 2
    alertHistory.append(alertEntry({ delivered: false, silent: true })); // 3
    alertHistory.append(alertEntry({ delivered: false, symbol: 'ETHUSDT_PERP' })); // 4
    alertStore.ack(1);
    const { messages, waitFor } = await connect(app);
    await waitFor(() => messages.some((m) => m.type === 'alertMissed'));
    const missed = messages.find((m) => m.type === 'alertMissed') as Extract<ServerMsg, { type: 'alertMissed' }>;
    expect(missed.count).toBe(1);
    expect(missed.entries.map((e) => e.seq)).toEqual([4]);
  });

  it('alertMissed is sent with 0 too, so the bell clears', async () => {
    const { app } = setup();
    const { messages, waitFor } = await connect(app);
    await waitFor(() => messages.some((m) => m.type === 'alertMissed'));
    expect(messages.find((m) => m.type === 'alertMissed')).toEqual({ type: 'alertMissed', count: 0, entries: [] });
  });

  it('delivery: connected() follows the sockets; alertFired reaches open windows only, never a later one', async () => {
    const { app, alertHistory } = setup();
    expect(app.delivery.connected()).toBe(false);
    const port = await listen(app);
    const first = await join(port);
    expect(app.delivery.connected()).toBe(true);
    const entry = alertHistory.append(alertEntry());
    app.delivery.deliver([entry], 'group');
    await first.waitFor(() => first.messages.some((m) => m.type === 'alertFired'));
    expect(first.messages.find((m) => m.type === 'alertFired')).toEqual({ type: 'alertFired', entries: [entry], groupTitle: 'group' });
    const second = await join(port);
    await second.waitFor(() => second.messages.some((m) => m.type === 'alertMissed'));
    await second.settle();
    expect(second.messages.some((m) => m.type === 'alertFired')).toBe(false);
  });

  it('a rule change is announced as alertRules with the new rev', async () => {
    const { app } = setup();
    const { messages, waitFor } = await connect(app);
    await app.inject({ method: 'POST', url: '/api/v1/alerts', headers: { origin: ORIGIN, 'content-type': 'application/json' }, payload: JSON.stringify(priceRule()) });
    await waitFor(() => messages.some((m) => m.type === 'alertRules'));
    expect(messages.find((m) => m.type === 'alertRules')).toEqual({ type: 'alertRules', rev: 1 });
  });
});
