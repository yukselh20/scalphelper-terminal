import type { BinanceStatus, Candle, ServerMsg, SymbolInfo } from '@scalphelper/shared';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type ApiDeps } from './api';
import type { KlineUpdate } from './feeds';
import { MarketStore } from './store';

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 2, fundingIntervalHours: 8 });
const candle = (t: number): Candle => ({ t, o: 1, h: 2, l: 0.5, c: 1.5, v: 10 });

function setup() {
  const list = [sym('BTCUSDT_PERP'), sym('ETHUSDT_PERP')];
  const store = new MarketStore();
  store.setSymbols(list);
  store.takeDirty();
  const state = {
    candleCalls: [] as any[],
    oiCalls: [] as any[],
    selected: [] as Array<string | null>,
    streams: [] as string[][],
    failCandles: false,
    klineCb: (_: KlineUpdate) => {},
    statusCb: (_: BinanceStatus) => {},
    oiCb: (_id: string, _t: number, _oi: number) => {},
  };
  const deps: ApiDeps = {
    symbols: { all: () => list, has: (id) => list.some((s) => s.id === id) },
    store,
    candles: {
      candles: async (id, tf, limit) => {
        state.candleCalls.push([id, tf, limit]);
        if (state.failCandles) throw new Error('binance down');
        return [candle(0), candle(3600)];
      },
      oiHistory: async (id, tf, times) => {
        state.oiCalls.push([id, tf, times]);
        return times.map((t) => ({ t, oi: 5 }));
      },
    },
    poller: { setSelected: (id) => state.selected.push(id), onSelectedOi: (cb) => (state.oiCb = cb) },
    stream: {
      setKlineStreams: (s) => state.streams.push([...s]),
      onKline: (cb) => (state.klineCb = cb),
      onStatus: (cb) => (state.statusCb = cb),
      status: () => 'up',
    },
    health: () => ({ ok: true, binance: { rest: true, ws: true }, proxy: false, symbols: 2, oiWindowMin: 15 }),
    flushMs: 0,
    allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
    ownHosts: ['127.0.0.1', 'localhost'],
  };
  return { deps, store, state, app: buildApp(deps) };
}

let cleanup: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const fn of cleanup.reverse()) await fn();
  cleanup = [];
});

async function connect(app: ReturnType<typeof buildApp>, origin: string | undefined = 'http://127.0.0.1:5173') {
  await app.listen({ host: '127.0.0.1', port: 0 });
  cleanup.push(() => app.close());
  const port = (app.server.address() as { port: number }).port;
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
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
  return { client, messages, waitFor, settle };
}

describe('REST API', () => {
  it('serves health and the symbol list', async () => {
    const { app } = setup();
    expect((await app.inject('/api/v1/health')).json()).toMatchObject({ ok: true, symbols: 2 });
    const symbols = (await app.inject('/api/v1/symbols')).json();
    expect(symbols.map((s: SymbolInfo) => s.id)).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
  });

  it('serves candles with a default of 1000 bars', async () => {
    const { app, state } = setup();
    const res = await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([candle(0), candle(3600)]);
    expect(state.candleCalls).toEqual([['BTCUSDT_PERP', '1h', 1000]]);
  });

  it('caps the candle limit', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h&limit=99999');
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=4h&limit=50');
    expect(state.candleCalls.map((c) => c[2])).toEqual([1500, 50]);
  });

  it('serves OI history aligned to the candle times, reusing the candles it just fetched', async () => {
    const { app, state } = setup();
    await app.inject('/api/v1/candles?symbol=BTCUSDT_PERP&interval=1h');
    const res = await app.inject('/api/v1/oi-history?symbol=BTCUSDT_PERP&interval=1h');
    expect(res.json()).toEqual([
      { t: 0, oi: 5 },
      { t: 3600, oi: 5 },
    ]);
    expect(state.oiCalls).toEqual([['BTCUSDT_PERP', '1h', [0, 3600]]]);
    expect(state.candleCalls).toHaveLength(1);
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
    expect((snapshot as any).rows.map((r: any) => r.id)).toEqual(['BTCUSDT_PERP', 'ETHUSDT_PERP']);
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

  it('watch selects the symbol, subscribes upstream and forwards only matching klines and OI', async () => {
    const { app, state } = setup();
    const { client, messages, waitFor, settle } = await connect(app);
    client.send(JSON.stringify({ type: 'watch', symbol: 'ETHUSDT_PERP', interval: '1mo' }));
    await waitFor(() => state.selected.length === 1);
    expect(state.selected).toEqual(['ETHUSDT_PERP']);
    expect(state.streams.at(-1)).toEqual(['ethusdt@kline_1M']);

    const before = messages.length;
    state.klineCb({ symbolId: 'BTCUSDT_PERP', interval: '1mo', bar: candle(1), closed: false });
    state.klineCb({ symbolId: 'ETHUSDT_PERP', interval: '1m', bar: candle(2), closed: false });
    state.oiCb('BTCUSDT_PERP', 111, 9);
    state.klineCb({ symbolId: 'ETHUSDT_PERP', interval: '1mo', bar: candle(3), closed: false });
    state.oiCb('ETHUSDT_PERP', 222, 7);
    await waitFor(() => messages.length >= before + 2);
    await settle();
    expect(messages.slice(before)).toEqual([
      { type: 'kline', symbol: 'ETHUSDT_PERP', interval: '1mo', bar: candle(3) },
      { type: 'oi', symbol: 'ETHUSDT_PERP', t: 222, oi: 7 },
    ]);
  });

  it('forwards Binance status changes', async () => {
    const { app, state } = setup();
    const { messages, waitFor } = await connect(app);
    state.statusCb('reconnecting');
    await waitFor(() => messages.at(-1)?.type === 'status');
    expect(messages.at(-1)).toEqual({ type: 'status', binance: 'reconnecting' });
  });

  it('survives garbage, unknown message types and unknown symbols', async () => {
    const { app, state } = setup();
    const { client, messages, waitFor } = await connect(app);
    client.send('not json at all');
    client.send(JSON.stringify({ type: 'explode' }));
    client.send(JSON.stringify({ type: 'watch', symbol: 'NOPEUSDT_PERP', interval: '1h' }));
    client.send(JSON.stringify({ type: 'watch', symbol: 'BTCUSDT_PERP', interval: '1M' }));
    client.send(JSON.stringify(null));
    client.send(JSON.stringify({ type: 'watch', symbol: 'BTCUSDT_PERP', interval: '5m' }));
    await waitFor(() => state.selected.length === 1);
    expect(state.selected).toEqual(['BTCUSDT_PERP']);
    expect(messages.filter((m) => m.type === 'error')).toHaveLength(5);
    expect(client.readyState).toBe(WebSocket.OPEN);
  });

  it('releases the selection and upstream streams when the client disconnects', async () => {
    const { app, state } = setup();
    const { client, waitFor } = await connect(app);
    client.send(JSON.stringify({ type: 'watch', symbol: 'BTCUSDT_PERP', interval: '1h' }));
    await waitFor(() => state.selected.length === 1);
    client.close();
    await waitFor(() => state.selected.length === 2);
    expect(state.selected.at(-1)).toBeNull();
    expect(state.streams.at(-1)).toEqual([]);
  });
});

describe('WebSocket origin check', () => {
  async function attempt(origin: string | undefined, allowed?: string[]) {
    const { deps } = setup();
    const app = buildApp(allowed ? { ...deps, allowedOrigins: allowed } : deps);
    await app.listen({ host: '127.0.0.1', port: 0 });
    cleanup.push(() => app.close());
    const port = (app.server.address() as { port: number }).port;
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
    cleanup.push(() => client.terminate());
    return new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`));
      client.once('error', (err) => resolve(`error ${err.message}`));
    });
  }

  it.each(['http://127.0.0.1:5173', 'http://localhost:5173'])('accepts the local web app at %s', async (origin) => {
    await expect(attempt(origin)).resolves.toBe('open');
  });

  it.each(['https://evil.example', 'http://127.0.0.1:9999', 'http://localhost:5173.evil.example', 'null'])('refuses a page from %s', async (origin) => {
    await expect(attempt(origin)).resolves.toBe('http 403');
  });

  it('refuses a connection that sends no Origin header', async () => {
    await expect(attempt(undefined)).resolves.toBe('http 403');
  });

  it.each(['/%77s', '/w%73', '/ws?x=1', '/ws/', '/nope', '/api/v1/health'])('refuses a disallowed origin on the path spelling %s', async (path) => {
    const { deps } = setup();
    const app = buildApp(deps);
    await app.listen({ host: '127.0.0.1', port: 0 });
    cleanup.push(() => app.close());
    const port = (app.server.address() as { port: number }).port;
    const client = new WebSocket(`ws://127.0.0.1:${port}${path}`, { origin: 'https://evil.example' });
    cleanup.push(() => client.terminate());
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`));
      client.once('error', (err) => resolve(`error ${err.message}`));
    });
    expect(outcome).not.toBe('open');
  });

  it('refuses a foreign Host even with an allowed Origin', async () => {
    const { deps } = setup();
    const app = buildApp(deps);
    await app.listen({ host: '127.0.0.1', port: 0 });
    cleanup.push(() => app.close());
    const port = (app.server.address() as { port: number }).port;
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: 'http://127.0.0.1:5173', headers: { host: 'evil.example' } });
    cleanup.push(() => client.terminate());
    const outcome = await new Promise<string>((resolve) => {
      client.once('open', () => resolve('open'));
      client.once('unexpected-response', (_req, res) => resolve(`http ${res.statusCode}`));
      client.once('error', (err) => resolve(`error ${err.message}`));
    });
    expect(outcome).toBe('http 403');
  });

  it('uses the configured list', async () => {
    await expect(attempt('http://127.0.0.1:3000', ['http://127.0.0.1:3000'])).resolves.toBe('open');
    await expect(attempt('http://127.0.0.1:5173', ['http://127.0.0.1:3000'])).resolves.toBe('http 403');
  });

  it('does not register a refused connection as a client', async () => {
    const { deps, state } = setup();
    const app = buildApp(deps);
    await app.listen({ host: '127.0.0.1', port: 0 });
    cleanup.push(() => app.close());
    const port = (app.server.address() as { port: number }).port;
    const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: 'https://evil.example' });
    await new Promise((resolve) => {
      client.once('unexpected-response', resolve);
      client.once('error', resolve);
    });
    expect(state.selected).toEqual([]);
    expect(state.streams).toEqual([]);
  });
});
