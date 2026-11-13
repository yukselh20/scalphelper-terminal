import websocket from '@fastify/websocket';
import {
  isTimeframeId,
  type BinanceStatus,
  type Candle,
  type Health,
  type OiPoint,
  type ServerMsg,
  type SymbolInfo,
  type TimeframeId,
} from '@scalphelper/shared';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { klineStreamName } from './binanceStream';
import type { KlineUpdate } from './feeds';
import { makeOriginCheck, type RequestFacts } from './originCheck';
import type { MarketStore } from './store';

export interface ApiDeps {
  symbols: { all(): SymbolInfo[]; has(id: string): boolean };
  store: MarketStore;
  candles: {
    candles(id: string, tf: TimeframeId, limit?: number): Promise<Candle[]>;
    oiHistory(id: string, tf: TimeframeId, candleTimesSec: number[]): Promise<OiPoint[]>;
  };
  poller: { setSelected(id: string | null): void; onSelectedOi(cb: (id: string, tMs: number, oi: number) => void): void };
  stream: {
    setKlineStreams(streams: Iterable<string>): void;
    onKline(cb: (update: KlineUpdate) => void): void;
    onStatus(cb: (status: BinanceStatus) => void): void;
    status(): BinanceStatus;
  };
  health: () => Health;
  /** How often changed watchlist rows are pushed to clients. 0 disables the timer (tests call flush()). */
  flushMs?: number;
  /**
   * Browser origins allowed to open /ws. A page on any other site (or a client that sends no Origin)
   * is refused, so a website open in the same browser cannot read the stream or change the selection.
   */
  allowedOrigins: string[];
  /** Host names this server is reached by directly; see originCheck. */
  ownHosts: string[];
}

export type App = FastifyInstance & { flush(): void };

const MAX_CANDLES = 1500;
const CANDLE_TIMES_TTL_MS = 15_000;

interface Watch {
  symbol: string;
  interval: TimeframeId;
}

export function buildApp(deps: ApiDeps): App {
  const app = Fastify({ logger: false, routerOptions: { ignoreTrailingSlash: true } });
  // An upgrade request for anything other than the WebSocket route would otherwise be left hanging,
  // which also keeps the server from shutting down. Close it before any handler runs.
  app.addHook('onRequest', async (request, reply) => {
    if (request.headers.upgrade && request.routeOptions.url !== '/ws') {
      reply.hijack();
      request.raw.socket.destroy();
    }
  });
  const originCheck = makeOriginCheck(deps.allowedOrigins, deps.ownHosts);
  const single = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const factsOf = (request: FastifyRequest): RequestFacts => ({
    host: single(request.headers.host),
    origin: single(request.headers.origin),
    secFetchSite: single(request.headers['sec-fetch-site']),
    method: request.method,
  });
  // Runs before routing decides anything else, so a refused request never reaches a handler
  // (and so never causes a Binance call). /ws has its own, stricter hook below.
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url === '/ws' || reply.sent) return;
    if (!originCheck.rest(factsOf(request))) await reply.code(403).send({ error: 'Origin not allowed' });
  });
  const clients = new Map<WebSocket, Watch | null>();
  let lastCandleTimes: { key: string; at: number; times: number[] } | null = null;

  const send = (socket: WebSocket, message: ServerMsg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const broadcast = (message: ServerMsg, filter?: (watch: Watch | null) => boolean) => {
    const text = JSON.stringify(message);
    for (const [socket, watch] of clients) {
      if (filter && !filter(watch)) continue;
      if (socket.readyState === socket.OPEN) socket.send(text);
    }
  };

  /** Applies the clients' watches upstream. One chart is active in Milestone 1, so the newest watch is "selected". */
  const applyWatches = (selected: string | null) => {
    const streams = new Set<string>();
    for (const watch of clients.values()) if (watch) streams.add(klineStreamName(watch.symbol, watch.interval));
    deps.stream.setKlineStreams(streams);
    deps.poller.setSelected(selected);
  };

  deps.stream.onKline((update) => {
    broadcast({ type: 'kline', symbol: update.symbolId, interval: update.interval, bar: update.bar }, (w) => w?.symbol === update.symbolId && w.interval === update.interval);
  });
  deps.stream.onStatus((status) => broadcast({ type: 'status', binance: status }));
  deps.poller.onSelectedOi((id, t, oi) => broadcast({ type: 'oi', symbol: id, t, oi }, (w) => w?.symbol === id));

  const flush = () => {
    const removed = deps.store.takeRemoved();
    const dirty = deps.store.takeDirty();
    if (removed.length > 0) broadcast({ type: 'watchlist', snapshot: true, rows: deps.store.snapshot() });
    else if (dirty.length > 0) broadcast({ type: 'watchlist', snapshot: false, rows: dirty });
  };

  const bad = (reply: FastifyReply, message: string) => reply.code(400).send({ error: message });
  const parseChartQuery = (query: any, reply: FastifyReply): Watch | null => {
    const symbol = typeof query?.symbol === 'string' ? query.symbol : '';
    const interval = typeof query?.interval === 'string' ? query.interval : '';
    if (deps.symbols.all().length === 0) {
      reply.code(503).send({ error: 'The backend is still loading the symbol list from Binance. Retrying shortly.' });
      return null;
    }
    if (!deps.symbols.has(symbol)) {
      bad(reply, `Unknown symbol: ${symbol || '(missing)'}`);
      return null;
    }
    if (!isTimeframeId(interval)) {
      bad(reply, `Unknown interval: ${interval || '(missing)'}`);
      return null;
    }
    return { symbol, interval };
  };
  const upstreamFailed = (reply: FastifyReply, err: unknown) => reply.code(502).send({ error: `Binance request failed: ${(err as Error).message}` });

  app.get('/api/v1/health', async () => deps.health());
  app.get('/api/v1/symbols', async () => deps.symbols.all());

  app.get('/api/v1/candles', async (request, reply) => {
    const query = request.query as any;
    const chart = parseChartQuery(query, reply);
    if (!chart) return reply;
    let limit = 1000;
    if (query.limit !== undefined) {
      limit = Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1) return bad(reply, 'limit must be a positive integer');
      limit = Math.min(limit, MAX_CANDLES);
    }
    try {
      const candles = await deps.candles.candles(chart.symbol, chart.interval, limit);
      lastCandleTimes = { key: `${chart.symbol}|${chart.interval}`, at: Date.now(), times: candles.map((c) => c.t) };
      return candles;
    } catch (err) {
      return upstreamFailed(reply, err);
    }
  });

  app.get('/api/v1/oi-history', async (request, reply) => {
    const chart = parseChartQuery(request.query, reply);
    if (!chart) return reply;
    try {
      const key = `${chart.symbol}|${chart.interval}`;
      const cached = lastCandleTimes && lastCandleTimes.key === key && Date.now() - lastCandleTimes.at < CANDLE_TIMES_TTL_MS ? lastCandleTimes.times : null;
      const times = cached ?? (await deps.candles.candles(chart.symbol, chart.interval, 1000)).map((c) => c.t);
      return await deps.candles.oiHistory(chart.symbol, chart.interval, times);
    } catch (err) {
      return upstreamFailed(reply, err);
    }
  });

  void app.register(async (instance) => {
    await instance.register(websocket);
    // No URL test here on purpose: this hook only runs for routes of this plugin instance (just /ws),
    // however the path was spelled. Comparing the raw URL let '/%77s' through, because the router
    // decodes the path before matching.
    instance.addHook('preValidation', async (request, reply) => {
      if (!originCheck.ws(factsOf(request))) {
        await reply.code(403).send({ error: 'Origin not allowed' });
      }
    });
    instance.get('/ws', { websocket: true }, (socket: WebSocket) => {
      clients.set(socket, null);
      send(socket, { type: 'status', binance: deps.stream.status() });
      send(socket, { type: 'watchlist', snapshot: true, rows: deps.store.snapshot() });

      socket.on('message', (raw) => {
        let message: any;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return send(socket, { type: 'error', message: 'Message is not JSON' });
        }
        if (!message || message.type !== 'watch') return send(socket, { type: 'error', message: 'Unknown message type' });
        if (typeof message.symbol !== 'string' || !deps.symbols.has(message.symbol)) return send(socket, { type: 'error', message: 'Unknown symbol' });
        if (typeof message.interval !== 'string' || !isTimeframeId(message.interval)) return send(socket, { type: 'error', message: 'Unknown interval' });
        clients.set(socket, { symbol: message.symbol, interval: message.interval });
        applyWatches(message.symbol);
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        clients.delete(socket);
        const remaining = [...clients.values()].filter((w): w is Watch => w !== null);
        applyWatches(remaining.at(-1)?.symbol ?? null);
      });
    });
  });

  const flushMs = deps.flushMs ?? 1000;
  const timer = flushMs > 0 ? setInterval(flush, flushMs) : null;
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
    for (const socket of clients.keys()) socket.terminate();
  });

  return Object.assign(app, { flush }) as App;
}
