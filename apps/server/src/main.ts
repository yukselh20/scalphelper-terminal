import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toBinanceSymbol } from '@scalphelper/shared';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { buildApp } from './api';
import { createBinanceRest, makeProxyFetch } from './binanceRest';
import { ALL_MARKET_STREAMS, BinanceStream } from './binanceStream';
import { Budget, type Lane } from './budget';
import type { Cost } from './weights';
import { CandleCache } from './candleCache';
import { CandleService, budgetedGet } from './candles';
import { createCoinGecko } from './coingecko';
import { openCoinGeckoFile } from './coingeckoFile';
import { loadConfig, redactUrl } from './config';
import type { DepthSnapshot } from './depthBook';
import { DepthFeed } from './depthFeed';
import { loadEnvFile } from './env';
import { FundamentalsService } from './fundamentals';
import { FundingSampler } from './fundingSampler';
import { JournalContext } from './journalContext';
import { JournalStore } from './journalStore';
import { JournalTracker } from './journalTracker';
import { OiHistory } from './oiHistory';
import { OiPoller } from './oiPoller';
import { RatioService } from './ratios';
import { ReconnectingSocket } from './reconnectingSocket';
import { SpotPrices } from './spotPrices';
import { ownOrigins } from './staticWeb';
import { MarketStore } from './store';
import { SymbolService } from './symbols';
import { WeightLog } from './weightLog';
import { WorkspaceStore } from './workspaceStore';
import { AlertEngine } from './alertEngine';
import { AlertHistory } from './alertHistory';
import { AlertStore } from './alertStore';
import { SetupScanner } from './setupScanner';
import { TabAlerts } from './tabAlerts';

const log = (message: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

// `<repo>/.env` (gitignored) may hold settings such as COINGECKO_API_KEY; real variables win.
loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)), process.env);
const config = loadConfig(process.env);
// Every Binance REST call goes through the budget, which keeps us under Binance's limits and
// makes background work wait before the coin on screen ever has to.
// WEIGHT_LOG=1: one line a minute with the request weight per endpoint and per lane (diagnostics).
const weightLog = process.env.WEIGHT_LOG === '1' ? new WeightLog() : null;
const budget = new Budget({ ceilings: config.ceilings, concurrency: config.sweepConcurrency, ...(weightLog ? { onStart: (lane: Lane, cost: Cost) => weightLog.noteLane(lane, cost) } : {}) });
const rawRest = createBinanceRest({
  baseUrl: config.restBase,
  fetch: makeProxyFetch(config.httpsProxy),
  onUsedWeight: (used, startedAt) => {
    budget.noteHeader(used, startedAt);
    weightLog?.noteHeader(used, startedAt);
  },
  onBackoff: (status, path, seconds) => {
    const { weight, oiHist } = budget.snapshot();
    log(`Budget bug: Binance answered ${status} for ${path}. All Binance calls pause for ${seconds} s. Counted weight ${weight.used}/${weight.limit}, OI history ${oiHist.used}/${oiHist.limit}.`);
  },
});
const rest = weightLog ? weightLog.wrap(rawRest) : rawRest;
const weightLogTimer = weightLog
  ? setInterval(() => {
      for (const minute of weightLog.take()) log(WeightLog.format(minute));
    }, 10_000)
  : null;
const store = new MarketStore();
const symbols = new SymbolService({ get: (path, params) => budgetedGet(rest, budget, 'active', path, params), pausedUntil: () => rest.pausedUntil() });
symbols.onWeightLimit((limit) => budget.setWeightLimit(limit));
symbols.onChange((list) => store.setSymbols(list));

// Recent OI samples survive restarts in a small cache file, so the startup backfill only has to
// fetch what is missing (the Binance history endpoint allows 1000 requests per 5 minutes).
const cacheFile = process.env.OI_CACHE_FILE ?? fileURLToPath(new URL('../../../.cache/oi-history.json', import.meta.url));
const history = new OiHistory(config.oiWindowMs, config.oiRetentionMs);
try {
  history.load(JSON.parse(readFileSync(cacheFile, 'utf8')), Date.now());
} catch {
  // No cache yet, or unreadable: the backfill covers it.
}
const saveCache = () => {
  try {
    mkdirSync(dirname(cacheFile), { recursive: true });
    writeFileSync(cacheFile, JSON.stringify(history.dump()));
  } catch (err) {
    log(`Could not write OI cache: ${(err as Error).message}`);
  }
};

const socket = new ReconnectingSocket({
  url: `${config.wsBase}/stream?streams=${ALL_MARKET_STREAMS.join('/')}`,
  agent: config.httpsProxy ? new HttpsProxyAgent(config.httpsProxy) : undefined,
});
const stream = new BinanceStream({ socket, store });
stream.onStatus((status) => log(`Binance stream: ${status}`));

const poller = new OiPoller({ rest, budget, symbols, store, history, config, log });
const candles = new CandleService(rest, budget);
const cache = new CandleCache({
  fetchCandles: (id, tf, limit, lane) => candles.candles(id, tf, limit, lane),
  fetchOiHist: (id, period, lane) => candles.oiHist(id, period, lane),
  oiHistRoom: (lane) => ({ ok: budget.hasRoom(lane, { budget: 'oiHist' }), retryInMs: budget.retryInMs(lane, { budget: 'oiHist' }) }),
  stream,
  log,
});
// Positioning ratios: on demand for the coin the Market Overview shows, counted against `oiHist`.
const ratios = new RatioService({
  get: (path, params, lane, options) => budgetedGet(rest, budget, lane, path, params, options),
  room: (lane) => ({ ok: budget.hasRoom(lane, { budget: 'oiHist' }), retryInMs: budget.retryInMs(lane, { budget: 'oiHist' }) }),
});
// Order books for the Market Overview coins: a second upstream socket, open only while one is shown.
const publicSocket = new ReconnectingSocket({
  url: `${config.publicWsBase}/stream`,
  agent: config.httpsProxy ? new HttpsProxyAgent(config.httpsProxy) : undefined,
});
publicSocket.on('status', (status) => log(`Binance depth stream: ${status}`));
const depth = new DepthFeed({
  socket: publicSocket,
  snapshot: (id, wanted) => budgetedGet<DepthSnapshot>(rest, budget, 'preload', '/fapi/v1/depth', { symbol: toBinanceSymbol(id), limit: 1000 }, { wanted }),
  bandPct: config.depthBandPct,
});
// Spot prices for the overview coins: one all-symbols call every 5 s while a coin is shown.
const spot = new SpotPrices({
  fetch: makeProxyFetch(config.httpsProxy),
  baseUrl: config.spotRestBase,
  symbols,
  futuresPrice: (id) => store.price(id),
  log,
});
// CoinGecko fundamentals: one file holds the monthly call count and the table, so a restart costs
// no call. The key is only ever handed to the client, which sends it as a header.
const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const cgFile = openCoinGeckoFile(config.dataDir, { log });
const coingecko = createCoinGecko({
  fetch: makeProxyFetch(config.httpsProxy),
  apiKey: config.coingeckoApiKey,
  monthlyCap: config.coingeckoMonthlyCap,
  usage: cgFile.usage,
  onUsage: (usage) => cgFile.saveUsage(usage),
  log,
});
const cgOverrides = readJson(join(config.dataDir, 'coingecko-map.json'));
const cgSymbolsFixture = readJson(fileURLToPath(new URL('../../../fixtures/coingecko.symbols.json', import.meta.url))) as { supported?: unknown } | null;
const fundamentals = new FundamentalsService({
  cg: coingecko,
  symbols,
  futuresPrice: (id) => store.price(id),
  load: () => cgFile.saved,
  save: (data) => cgFile.saveTable(data),
  overrides:
    cgOverrides && typeof cgOverrides === 'object' && !Array.isArray(cgOverrides)
      ? Object.fromEntries(Object.entries(cgOverrides).filter(([, v]) => typeof v === 'string' || v === null))
      : {},
  symbolsLookup: cgSymbolsFixture?.supported === true,
  log,
});
log(config.coingeckoApiKey ? 'CoinGecko: key set' : 'CoinGecko: no key, keyless');
// Per-minute funding samples for the Funding trend row, from the mark-price stream. No REST.
const fundingSampler = new FundingSampler({ store, symbols });
// The saved workspace: read before the server answers anything, so the first GET is the real one.
const workspace = new WorkspaceStore({ dir: config.dataDir, log, newId: () => randomUUID().slice(0, 12) });
workspace.load();

// Alerts: rules and their state in alerts.json, the history in alert-history.jsonl (DATA_DIR).
const alertStore = new AlertStore({ dir: config.dataDir, log, newId: () => randomUUID().slice(0, 12) });
alertStore.load();
const alertHistory = new AlertHistory({ dir: config.dataDir, log, counter: alertStore });
alertHistory.load();
const alertCtx = () => ({ symbols: new Set(symbols.all().map((s) => s.id)), lists: new Set(workspace.get().lists.map((l) => l.id)) });
// The checkers are built after the app, which owns the delivery to the browser windows.
let alertStatus: () => import('@scalphelper/shared').AlertStatus[] = () => [];

// The trade journal: an append-only log in DATA_DIR. It records and measures; it never places an order.
const journal = new JournalStore({ dir: config.dataDir, log, newId: () => randomUUID() });
journal.load();
const journalContext = new JournalContext({
  store,
  symbols,
  workspace,
  funding: fundingSampler,
  ratios,
  candles: cache,
  oi: cache,
  depthSnapshot: (id, wanted) => budgetedGet<DepthSnapshot>(rest, budget, 'alerts', '/fapi/v1/depth', { symbol: toBinanceSymbol(id), limit: 1000 }, { wanted }),
  bandPct: config.depthBandPct,
  oiWindowMin: config.oiWindowMs / 60_000,
  now: () => stream.binanceNow(),
});
depth.onReading((id, reading) => journalContext.noteDepth(id, reading));
const journalTracker = new JournalTracker({
  store: journal,
  context: journalContext,
  price: (id) => store.price(id),
  now: () => stream.binanceNow(),
  symbols,
  klines: (id, query) => candles.klines(id, query),
  minuteTrades: (id, minute) => candles.minuteTrades(id, minute),
  fundingRates: (id, from) => candles.fundingRates(id, from),
  log,
});

let restOk = false;
// `npm start` passes --web: the backend then also serves the production build of the web app,
// so the app runs on this one address without the Vite dev server.
const webDir = process.argv.includes('--web') ? fileURLToPath(new URL('../../web/dist', import.meta.url)) : undefined;

const app = buildApp({
  symbols,
  store,
  cache,
  poller,
  stream,
  workspace,
  ratios,
  funding: fundingSampler,
  depth,
  spot,
  fundamentals,
  alerts: { store: alertStore, history: alertHistory, status: () => alertStatus(), ctx: alertCtx },
  journal: { store: journal, tracker: journalTracker, now: () => stream.binanceNow() },
  // A page served from here has this server's own origin.
  allowedOrigins: webDir ? [...config.allowedOrigins, ...ownOrigins(config.port)] : config.allowedOrigins,
  webDir,
  ownHosts: ['127.0.0.1', 'localhost', '[::1]', config.host],
  health: () => ({
    ok: restOk && stream.status() === 'up',
    binance: { rest: restOk && rest.pausedUntil() < Date.now(), ws: stream.status() === 'up' },
    proxy: Boolean(config.httpsProxy),
    symbols: symbols.all().length,
    oiWindowMin: config.oiWindowMs / 60_000,
    ...budget.snapshot(),
    sweep: poller.sweepStats(),
  }),
});

// Free alerts (price, OI change, funding level and trend): no Binance request.
const alertEngine = new AlertEngine({
  store,
  symbols,
  tickerAgeMs: () => stream.tickerAgeMs(),
  oi: history,
  funding: fundingSampler,
  candles: cache,
  rules: alertStore,
  history: alertHistory,
  workspace,
  delivery: app.delivery,
  log,
});
const record = alertEngine.record.bind(alertEngine);
// The setup funnel: stage 1 free, the short list in the alerts lane (after the browser's preloads).
const setupScanner = new SetupScanner({
  store,
  symbols,
  tickerAgeMs: () => stream.tickerAgeMs(),
  ratios,
  candles: cache,
  dayOpen: async (id) => {
    const raw = await budgetedGet<unknown[][]>(rest, budget, 'alerts', '/fapi/v1/klines', { symbol: toBinanceSymbol(id), interval: '1d', limit: 1 });
    const bar = Array.isArray(raw) ? raw[raw.length - 1] : undefined;
    return { openTime: Number(bar?.[0]), open: Number(bar?.[1]) };
  },
  rules: alertStore,
  record,
  log,
});
// Lean and crowded side of the open tabs, once a minute after the funding sample.
const tabAlerts = new TabAlerts({ workspace, store, symbols, funding: fundingSampler, ratios, candles: cache, rules: alertStore, record, log });
alertStatus = () => [...setupScanner.status(), ...alertEngine.status(), ...tabAlerts.status()];
poller.onSweep(() => alertEngine.checkOi());
fundingSampler.onSample(() => {
  alertEngine.checkFundingTrend().catch((err) => log(`Alerts: funding trend check failed: ${(err as Error).message}`));
  tabAlerts.check().catch((err) => log(`Alerts: tab check failed: ${(err as Error).message}`));
});

async function loadSymbolsWithRetry(): Promise<void> {
  for (let delay = 2000; ; delay = Math.min(delay * 2, 30_000)) {
    try {
      await symbols.load();
      restOk = true;
      log(`Loaded ${symbols.all().length} USDT perpetuals from Binance`);
      return;
    } catch (err) {
      restOk = false;
      log(`Cannot reach Binance REST (${(err as Error).message}). Retrying in ${delay / 1000} s. If Binance is blocked here, set HTTPS_PROXY.`);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

await app.listen({ host: config.host, port: config.port });
log(`ScalpHelper backend on http://${config.host}:${config.port}${config.httpsProxy ? ` (via proxy ${redactUrl(config.httpsProxy)})` : ''}`);
if (webDir) log(`Open http://${config.host === '0.0.0.0' ? '127.0.0.1' : config.host}:${config.port} in the browser`);

stream.start();
await loadSymbolsWithRetry();
symbols.startRefreshing((err) => log(`Symbol refresh failed: ${(err as Error).message}`));
poller.start();
fundingSampler.start();
fundamentals.start();
cache.start();
alertHistory.start();
alertEngine.start();
setupScanner.start();
journalTracker.start();
const cacheTimer = setInterval(saveCache, config.sweepIntervalMs);

const shutdown = () => {
  clearInterval(cacheTimer);
  if (weightLogTimer) clearInterval(weightLogTimer);
  saveCache();
  poller.stop();
  fundingSampler.stop();
  depth.stop();
  spot.stop();
  fundamentals.stop();
  cache.stop();
  alertEngine.stop();
  setupScanner.stop();
  journalTracker.stop();
  alertHistory.stop();
  alertStore.flush();
  symbols.stop();
  stream.stop();
  void app.close().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
// Windows: closing the console window (SIGHUP) or Ctrl+Break (SIGBREAK).
process.on('SIGHUP', shutdown);
process.on('SIGBREAK', shutdown);
