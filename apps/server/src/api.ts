import websocket from '@fastify/websocket';
import {
  isTimeframeId,
  type AlertStatus,
  type BinanceStatus,
  type Candle,
  type ChartPair,
  type DepthReading,
  type FundingSample,
  type Fundamentals,
  type Health,
  type OiPoint,
  type RatioKind,
  type RatioPeriod,
  type RatioPoint,
  type ServerMsg,
  type SymbolInfo,
  type TimeframeId,
  type WorkspaceFile,
} from '@scalphelper/shared';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import type { Lane } from './budget';
import { FIRST_LOAD_BARS, OiLimitError, type Timed } from './candleCache';
import type { KlineUpdate } from './feeds';
import { journalRoutes, type JournalDeps } from './journalApi';
import { makeOriginCheck, type RequestFacts } from './originCheck';
import { serveWeb } from './staticWeb';
import type { MarketStore } from './store';
import type { Delivery } from './alertEngine';
import type { AlertHistory } from './alertHistory';
import type { AlertStore, Ctx } from './alertStore';
import type { PutResult } from './workspaceStore';

export interface ApiDeps {
  symbols: { all(): SymbolInfo[]; has(id: string): boolean };
  store: MarketStore;
  cache: {
    candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Timed<Candle[]>>;
    oiHistory(id: string, tf: TimeframeId, lane: Lane, options: { afterDeepen: boolean; raw?: boolean }): Promise<Timed<OiPoint[]>>;
    /** `reference`: symbols only reference panels show; their OI refreshes in the reference lane. */
    setPinned(charts: ChartPair[], preload: ChartPair[], reference?: string[]): void;
  };
  poller: { setFast(ids: string[], reference?: string[]): void; onFastOi(cb: (id: string, tMs: number, oi: number) => void): void };
  stream: {
    onKline(cb: (update: KlineUpdate) => void): void;
    onStatus(cb: (status: BinanceStatus) => void): void;
    status(): BinanceStatus;
  };
  health: () => Health;
  /** Positioning ratio series (ratios.ts). */
  ratios: { series(id: string, kind: RatioKind, period: RatioPeriod, lane: Lane): Promise<Timed<RatioPoint[]>> };
  /** Order book readings for the overview coins (depthFeed.ts). */
  depth: { setCoins(ids: string[]): void; onReading(cb: (id: string, reading: DepthReading) => void): void };
  /** Spot prices for the overview coins (spotPrices.ts). */
  spot: { setCoins(ids: string[]): void; onPrice(cb: (id: string, price: number | null) => void): void; current(id: string): number | null | undefined };
  /** The CoinGecko table (fundamentals.ts). */
  fundamentals: { table(): Fundamentals[]; want(symbolIds: string[]): void; onRecord(cb: (record: Fundamentals) => void): void };
  /** Per-minute funding samples (fundingSampler.ts). */
  funding: { samples(id: string): FundingSample[] };
  /** The saved workspace (workspaceStore). */
  workspace: { get(): WorkspaceFile; put(raw: unknown): PutResult };
  /** Alert rules, history and the checkers' live status. */
  alerts: {
    store: Pick<AlertStore, 'rules' | 'rev' | 'create' | 'replace' | 'remove' | 'importRules' | 'ackSeq' | 'ack' | 'onChange' | 'loadProblem'>;
    history: Pick<AlertHistory, 'page' | 'missed' | 'writeError'>;
    status(): AlertStatus[];
    /** Listed symbols and the workspace's list ids, for validating a rule. */
    ctx(): Ctx;
  };
  /** The trade journal; without it its routes do not exist. */
  journal?: JournalDeps;
  /** How often changed watchlist rows are pushed to clients. 0 disables the timer (tests call flush()). */
  flushMs?: number;
  /**
   * Browser origins allowed to use the API. A page on any other site is refused, so a website open
   * in the same browser cannot read the stream, change what is watched or make us call Binance.
   */
  allowedOrigins: string[];
  /** Host names this server is reached by directly; see originCheck. */
  ownHosts: string[];
  /** Folder of the built web app. When set, the backend serves it too, under the same Origin / Host rule. */
  webDir?: string;
}

/** `delivery`: hands fired alerts to the open windows (the alert checkers call it). */
export type App = FastifyInstance & { flush(): void; delivery: Delivery };

const MAX_CANDLES = 1500;
/** Largest workspace PUT body. */
const WORKSPACE_BODY_LIMIT = 1_048_576;
/** Largest alert rule body, and alerts import file. */
const ALERT_BODY_LIMIT = 65_536;
const ALERT_IMPORT_LIMIT = 1_048_576;
const HISTORY_PAGE = 100;
/** Per-client caps on a `view` message. */
export const VIEW_CAPS = { charts: 32, fast: 4, preload: 200 };
/** Overview coins served at once across all windows (depth book, spot, website). */
export const OVERVIEW_CAP = 2;

/** What one browser window shows and wants kept warm. */
interface View {
  charts: ChartPair[];
  chartKeys: Set<string>;
  fast: Set<string>;
  preload: ChartPair[];
  /** Symbols this window shows only in reference panels. */
  reference: Set<string>;
  /** The coin this window's Market Overview panel shows. */
  overview: string | null;
}

const pairKey = (symbol: string, interval: string) => `${symbol}|${interval}`;
const RATIO_KINDS: readonly unknown[] = ['longShort', 'topTraders', 'exposure'] satisfies RatioKind[];
const RATIO_PERIODS: readonly unknown[] = ['5m', '1h'] satisfies RatioPeriod[];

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
  const clients = new Map<WebSocket, View | null>();

  const send = (socket: WebSocket, message: ServerMsg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };
  const broadcast = (message: ServerMsg, filter?: (view: View | null) => boolean) => {
    const text = JSON.stringify(message);
    for (const [socket, view] of clients) {
      if (filter && !filter(view)) continue;
      if (socket.readyState === socket.OPEN) socket.send(text);
    }
  };

  /** Applies the union of every client's view to the cache (streams, warm pairs) and the fast OI poll. */
  const applyViews = () => {
    const views = [...clients.values()].filter((v): v is View => v !== null);
    const charts = new Map<string, ChartPair>();
    const fast = new Set<string>();
    // A symbol is in the reference lane only when no window uses it for anything else.
    const reference = new Set<string>();
    const otherwise = new Set<string>();
    for (const view of views) {
      for (const pair of view.charts) charts.set(pairKey(pair.symbol, pair.interval), pair);
      for (const id of view.fast) fast.add(id);
      for (const id of view.reference) reference.add(id);
      for (const id of [...view.fast, ...view.charts.map((p) => p.symbol)]) if (!view.reference.has(id)) otherwise.add(id);
    }
    const referenceOnly = [...reference].filter((id) => !otherwise.has(id));
    // Each client's preload list is ordered by importance; take them in turns so that when the
    // cache has to cut from the end, every window loses its least important pairs first.
    const preload: ChartPair[] = [];
    const longest = Math.max(0, ...views.map((v) => v.preload.length));
    for (let i = 0; i < longest; i++) {
      for (const view of views) {
        const pair = view.preload[i];
        if (pair) preload.push(pair);
      }
    }
    deps.cache.setPinned([...charts.values()], preload, referenceOnly);
    deps.poller.setFast([...fast], referenceOnly);
    const overview = [...new Set(views.map((v) => v.overview).filter((id): id is string => id !== null))].slice(0, OVERVIEW_CAP);
    deps.depth.setCoins(overview);
    deps.spot.setCoins(overview);
    deps.fundamentals.want(overview);
  };

  /** Reads a `view` message. Unknown symbols and intervals are dropped and named; the rest applies. */
  const parseView = (message: any): { view: View; dropped: string[] } | null => {
    if (!Array.isArray(message.charts) || !Array.isArray(message.fast) || !Array.isArray(message.preload)) return null;
    const dropped: string[] = [];
    const pairs = (list: unknown[], cap: number, label: string): ChartPair[] => {
      const out: ChartPair[] = [];
      const seen = new Set<string>();
      for (const item of list) {
        const symbol = (item as any)?.symbol;
        const interval = (item as any)?.interval;
        if (typeof symbol !== 'string' || typeof interval !== 'string' || !deps.symbols.has(symbol) || !isTimeframeId(interval)) {
          dropped.push(`${label} ${String(symbol).slice(0, 40)}/${String(interval).slice(0, 10)}`);
          continue;
        }
        const key = pairKey(symbol, interval);
        if (seen.has(key)) continue;
        seen.add(key);
        if (out.length < cap) out.push({ symbol, interval });
      }
      return out;
    };
    const charts = pairs(message.charts, VIEW_CAPS.charts, 'chart');
    const preload = pairs(message.preload, VIEW_CAPS.preload, 'preload');
    const fast = new Set<string>();
    for (const id of message.fast) {
      if (typeof id !== 'string' || !deps.symbols.has(id)) dropped.push(`fast ${String(id).slice(0, 40)}`);
      else if (fast.size < VIEW_CAPS.fast) fast.add(id);
    }
    // Optional; unknown entries are ignored silently, since they only choose a lane.
    const reference = new Set<string>(Array.isArray(message.reference) ? message.reference.filter((id: unknown) => typeof id === 'string' && deps.symbols.has(id)).slice(0, VIEW_CAPS.charts) : []);
    // Optional; an unknown coin is ignored silently, like `reference`.
    const overview = typeof message.overview === 'string' && deps.symbols.has(message.overview) ? message.overview : null;
    return { view: { charts, chartKeys: new Set(charts.map((p) => pairKey(p.symbol, p.interval))), fast, preload, reference, overview }, dropped };
  };

  deps.stream.onKline((update) => {
    const key = pairKey(update.symbolId, update.interval);
    broadcast({ type: 'kline', symbol: update.symbolId, interval: update.interval, bar: update.bar }, (v) => v?.chartKeys.has(key) ?? false);
  });
  deps.stream.onStatus((status) => broadcast({ type: 'status', binance: status }));
  deps.poller.onFastOi((id, t, oi) => broadcast({ type: 'oi', symbol: id, t, oi }, (v) => v?.fast.has(id) ?? false));
  deps.depth.onReading((id, reading) => broadcast({ type: 'depth', symbol: id, ...reading }, (v) => v?.overview === id));
  deps.spot.onPrice((id, price) => broadcast({ type: 'spot', symbol: id, price }, (v) => v?.overview === id));
  deps.fundamentals.onRecord((record) => broadcast({ type: 'fundamentals', record }));
  deps.alerts.store.onChange((rev) => broadcast({ type: 'alertRules', rev }));
  deps.journal?.store.onChange((rev) => broadcast({ type: 'journal', rev }));
  const delivery: Delivery = {
    connected: () => [...clients.keys()].some((socket) => socket.readyState === socket.OPEN),
    deliver: (entries, groupTitle) => broadcast({ type: 'alertFired', entries, ...(groupTitle ? { groupTitle } : {}) }),
  };

  const flush = () => {
    const removed = deps.store.takeRemoved();
    const dirty = deps.store.takeDirty();
    if (removed.length > 0) broadcast({ type: 'watchlist', snapshot: true, rows: deps.store.snapshot() });
    else if (dirty.length > 0) broadcast({ type: 'watchlist', snapshot: false, rows: dirty });
  };

  const bad = (reply: FastifyReply, message: string) => reply.code(400).send({ error: message });
  /** The `symbol` query parameter when it is a listed symbol; otherwise the reply is sent (503 or 400). */
  const parseSymbol = (query: any, reply: FastifyReply): string | null => {
    const symbol = typeof query?.symbol === 'string' ? query.symbol : '';
    if (deps.symbols.all().length === 0) {
      reply.code(503).send({ error: 'The backend is still loading the symbol list from Binance. Retrying shortly.' });
      return null;
    }
    if (!deps.symbols.has(symbol)) {
      bad(reply, `Unknown symbol: ${symbol || '(missing)'}`);
      return null;
    }
    return symbol;
  };
  const parseChartQuery = (query: any, reply: FastifyReply): ChartPair | null => {
    const symbol = parseSymbol(query, reply);
    if (symbol === null) return null;
    const interval = typeof query?.interval === 'string' ? query.interval : '';
    if (!isTimeframeId(interval)) {
      bad(reply, `Unknown interval: ${interval || '(missing)'}`);
      return null;
    }
    return { symbol, interval };
  };
  const upstreamFailed = (reply: FastifyReply, err: unknown) => reply.code(502).send({ error: `Binance request failed: ${(err as Error).message}` });
  /** Lets the browser (and the switch-time measurement) see whether Binance had to be asked. */
  const timing = (reply: FastifyReply, result: Timed<unknown>) =>
    reply.header('Server-Timing', `cache;desc=${result.cache}, upstream;dur=${Math.round(result.upstreamMs)}`);

  app.get('/api/v1/health', async () => deps.health());
  app.get('/api/v1/symbols', async () => deps.symbols.all());
  app.get('/api/v1/fundamentals', async () => deps.fundamentals.table());

  app.get('/api/v1/candles', async (request, reply) => {
    const query = request.query as any;
    const chart = parseChartQuery(query, reply);
    if (!chart) return reply;
    let limit = FIRST_LOAD_BARS;
    if (query.limit !== undefined) {
      limit = Number(query.limit);
      if (!Number.isInteger(limit) || limit < 1) return bad(reply, 'limit must be a positive integer');
      limit = Math.min(limit, MAX_CANDLES);
    }
    // `bg=1` marks work that is not the coin switch itself (deepening the history afterwards);
    // `lane=reference` is the reference panel, which waits before the coin being stepped through.
    const lane: Lane = query.bg === '1' ? 'preload' : query.lane === 'reference' ? 'reference' : 'active';
    try {
      const result = await deps.cache.candles(chart.symbol, chart.interval, limit, lane);
      timing(reply, result);
      return result.data;
    } catch (err) {
      return upstreamFailed(reply, err);
    }
  });

  app.get('/api/v1/oi-history', async (request, reply) => {
    const chart = parseChartQuery(request.query, reply);
    if (!chart) return reply;
    const query = request.query as any;
    // `lane=preload`: the checklist's background read. It never waits for older OI pages, and at the
    // lane's OI-history ceiling it gets the 503 below like any other read.
    const lane: Lane = query.lane === 'reference' ? 'reference' : query.lane === 'preload' ? 'preload' : 'active';
    // `bg=1`: the read after a deepening, which may wait for older OI pages. A switch never does.
    const afterDeepen = query.bg === '1' && lane !== 'preload';
    // `raw=1`: each bar gets only the point at its own close, so a hole stays a hole (the checklist).
    const raw = query.raw === '1';
    try {
      const result = await deps.cache.oiHistory(chart.symbol, chart.interval, lane, { afterDeepen, ...(raw ? { raw } : {}) });
      timing(reply, result);
      return result.data;
    } catch (err) {
      if (err instanceof OiLimitError) return reply.code(503).send({ error: err.message, retryInMs: err.retryInMs });
      return upstreamFailed(reply, err);
    }
  });

  // Per-minute funding samples. Memory only: no lane, no Binance request.
  app.get('/api/v1/funding-trend', async (request, reply) => {
    const symbol = parseSymbol(request.query, reply);
    if (symbol === null) return reply;
    return deps.funding.samples(symbol);
  });

  // Positioning ratios for the Market Overview. Always background work: the preload lane.
  app.get('/api/v1/ratio', async (request, reply) => {
    const query = request.query as any;
    const symbol = parseSymbol(query, reply);
    if (symbol === null) return reply;
    const kind = query.kind;
    const period = query.period;
    if (!RATIO_KINDS.includes(kind)) return bad(reply, `Unknown kind: ${String(kind ?? '(missing)').slice(0, 20)}`);
    if (!RATIO_PERIODS.includes(period)) return bad(reply, `Unknown period: ${String(period ?? '(missing)').slice(0, 20)}`);
    if (kind === 'exposure' && period === '1h') return bad(reply, 'exposure is served at period 5m only');
    try {
      const result = await deps.ratios.series(symbol, kind, period, 'preload');
      timing(reply, result);
      return result.data;
    } catch (err) {
      if (err instanceof OiLimitError) return reply.code(503).send({ error: err.message, retryInMs: err.retryInMs });
      return upstreamFailed(reply, err);
    }
  });

  app.get('/api/v1/workspace', async () => deps.workspace.get());
  // The origin hook above has already refused a PUT without an allowed Origin, and Fastify refuses
  // a body that is too large (413), of an unknown type (415) or broken JSON (400) before this runs.
  const isJson = (request: FastifyRequest) => /^application\/json\s*(;|$)/i.test(single(request.headers['content-type']) ?? '');
  const workspaceRoute = {
    bodyLimit: WORKSPACE_BODY_LIMIT,
    // Fastify would also accept text/plain; the workspace is JSON only.
    preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
      if (!isJson(request)) await reply.code(415).send({ error: 'The workspace must be sent as application/json' });
    },
  };
  app.put('/api/v1/workspace', workspaceRoute, async (request, reply) => {
    const result = deps.workspace.put(request.body);
    switch (result.status) {
      case 200:
        return { rev: result.rev };
      case 409:
        return reply.code(409).send(result.file);
      default:
        return reply.code(result.status).send({ error: result.error });
    }
  });

  // ---- alerts ----
  const alertRoute = (bodyLimit: number) => ({
    bodyLimit,
    preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
      if (!isJson(request)) await reply.code(415).send({ error: 'Alerts must be sent as application/json' });
    },
  });
  const ruleAnswer = (reply: FastifyReply, result: ReturnType<ApiDeps['alerts']['store']['create']>) =>
    result.status === 200 ? result.rule : reply.code(result.status).send({ error: result.error });
  app.get('/api/v1/alerts', async () => {
    const { store, history } = deps.alerts;
    const notices = [store.loadProblem(), history.writeError()].filter((n): n is string => n !== null);
    return { rev: store.rev(), rules: store.rules(), status: deps.alerts.status(), notices };
  });
  app.post('/api/v1/alerts', alertRoute(ALERT_BODY_LIMIT), async (request, reply) => ruleAnswer(reply, deps.alerts.store.create(request.body, deps.alerts.ctx())));
  app.put('/api/v1/alerts/:id', alertRoute(ALERT_BODY_LIMIT), async (request, reply) => {
    const { id } = request.params as { id: string };
    return ruleAnswer(reply, deps.alerts.store.replace(id, request.body, deps.alerts.ctx()));
  });
  app.delete('/api/v1/alerts/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    const status = deps.alerts.store.remove(id);
    if (status === 200) return {};
    return reply.code(status).send({ error: status === 400 ? 'The setup rules cannot be deleted; switch them off instead' : 'No such alert' });
  });
  app.post('/api/v1/alerts/import', alertRoute(ALERT_IMPORT_LIMIT), async (request) => deps.alerts.store.importRules(request.body, deps.alerts.ctx()));
  app.get('/api/v1/alerts/history', async (request, reply) => {
    const q = request.query as { before?: string; limit?: string };
    const before = q.before === undefined ? undefined : Number(q.before);
    const limit = q.limit === undefined ? HISTORY_PAGE : Number(q.limit);
    if (before !== undefined && !Number.isInteger(before)) return bad(reply, 'before: a whole number');
    if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE) return bad(reply, `limit: 1 to ${HISTORY_PAGE}`);
    return deps.alerts.history.page(before, limit);
  });
  app.post('/api/v1/alerts/ack', alertRoute(ALERT_BODY_LIMIT), async (request, reply) => {
    const seq = (request.body as { seq?: unknown } | null)?.seq;
    if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 0) return bad(reply, 'seq: a whole number');
    deps.alerts.store.ack(seq);
    return { ackSeq: deps.alerts.store.ackSeq() };
  });

  if (deps.journal) journalRoutes(app, deps.journal, isJson);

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
      // What fired while no window was open; a reconnect gets this, never old alerts as alertFired.
      const missed = deps.alerts.history.missed(deps.alerts.store.ackSeq());
      send(socket, { type: 'alertMissed', count: missed.length, entries: missed });

      socket.on('message', (raw) => {
        let message: any;
        try {
          message = JSON.parse(raw.toString());
        } catch {
          return send(socket, { type: 'error', message: 'Message is not JSON' });
        }
        if (!message || message.type !== 'view') return send(socket, { type: 'error', message: 'Unknown message type' });
        const parsed = parseView(message);
        if (!parsed) return send(socket, { type: 'error', message: 'A view message needs the lists charts, fast and preload' });
        const overview = parsed.view.overview;
        const turned = overview !== null && clients.get(socket)?.overview !== overview;
        // A coin already served is not reported again until its value changes: send what it was.
        const known = turned ? deps.spot.current(overview) : undefined;
        clients.set(socket, parsed.view);
        applyViews();
        if (known !== undefined) send(socket, { type: 'spot', symbol: overview!, price: known });
        if (parsed.dropped.length > 0) {
          const named = parsed.dropped.slice(0, 10).join(', ');
          send(socket, { type: 'error', message: `Ignored ${parsed.dropped.length} unknown view entries: ${named}${parsed.dropped.length > 10 ? ', …' : ''}` });
        }
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        clients.delete(socket);
        applyViews();
      });
    });
  });

  if (deps.webDir) serveWeb(app, deps.webDir);

  const flushMs = deps.flushMs ?? 1000;
  const timer = flushMs > 0 ? setInterval(flush, flushMs) : null;
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer);
    for (const socket of clients.keys()) socket.terminate();
  });

  return Object.assign(app, { flush, delivery }) as App;
}
