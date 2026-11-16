import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { toBinanceSymbol } from '@scalphelper/shared';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { buildApp } from './api';
import { createBinanceRest, makeProxyFetch } from './binanceRest';
import { ALL_MARKET_STREAMS, BinanceStream } from './binanceStream';
import { Budget } from './budget';
import { CandleCache } from './candleCache';
import { CandleService, budgetedGet } from './candles';
import { createCoinGecko, type CgUsage } from './coingecko';
import { loadConfig, redactUrl } from './config';
import type { DepthSnapshot } from './depthBook';
import { DepthFeed } from './depthFeed';
import { loadEnvFile } from './env';
import { FundamentalsService } from './fundamentals';
import { FundingSampler } from './fundingSampler';
import { OiHistory } from './oiHistory';
import { OiPoller } from './oiPoller';
import { RatioService } from './ratios';
import { ReconnectingSocket } from './reconnectingSocket';
import { SpotPrices } from './spotPrices';
import { ownOrigins } from './staticWeb';
import { MarketStore } from './store';
import { SymbolService } from './symbols';
import { WorkspaceStore } from './workspaceStore';

const log = (message: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

// `<repo>/.env` (gitignored) may hold settings such as COINGECKO_API_KEY; real variables win.
loadEnvFile(fileURLToPath(new URL('../../../.env', import.meta.url)), process.env);
const config = loadConfig(process.env);
// Every Binance REST call goes through the budget, which keeps us under Binance's limits and
// makes background work wait before the coin on screen ever has to.
const budget = new Budget({ ceilings: config.ceilings, concurrency: config.sweepConcurrency });
const rest = createBinanceRest({
  baseUrl: config.restBase,
  fetch: makeProxyFetch(config.httpsProxy),
  onUsedWeight: (used, startedAt) => budget.noteHeader(used, startedAt),
  onBackoff: (status, path, seconds) => {
    const { weight, oiHist } = budget.snapshot();
    log(`Budget bug: Binance answered ${status} for ${path}. All Binance calls pause for ${seconds} s. Counted weight ${weight.used}/${weight.limit}, OI history ${oiHist.used}/${oiHist.limit}.`);
  },
});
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
  get: (path, params, lane) => budgetedGet(rest, budget, lane, path, params),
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
  snapshot: (id) => budgetedGet<DepthSnapshot>(rest, budget, 'preload', '/fapi/v1/depth', { symbol: toBinanceSymbol(id), limit: 1000 }),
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
const cgFile = join(config.dataDir, 'coingecko.json');
const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};
const cgSaved = readJson(cgFile) as { usage?: CgUsage } | null;
let cgUsage: CgUsage =
  cgSaved && typeof cgSaved.usage?.month === 'string' && Number.isFinite(cgSaved.usage.used) ? cgSaved.usage : { month: new Date().toISOString().slice(0, 7), used: 0 };
let cgTable: unknown = cgSaved;
const writeCgFile = () => {
  try {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(`${cgFile}.tmp`, JSON.stringify({ ...(cgTable as object), usage: cgUsage }));
    renameSync(`${cgFile}.tmp`, cgFile);
  } catch (err) {
    log(`Could not write ${cgFile}: ${(err as Error).message}`);
  }
};
const coingecko = createCoinGecko({
  fetch: makeProxyFetch(config.httpsProxy),
  apiKey: config.coingeckoApiKey,
  monthlyCap: config.coingeckoMonthlyCap,
  usage: cgUsage,
  onUsage: (usage) => {
    cgUsage = usage;
    writeCgFile();
  },
  log,
});
const cgOverrides = readJson(join(config.dataDir, 'coingecko-map.json'));
const cgSymbolsFixture = readJson(fileURLToPath(new URL('../../../fixtures/coingecko.symbols.json', import.meta.url))) as { supported?: unknown } | null;
const fundamentals = new FundamentalsService({
  cg: coingecko,
  symbols,
  futuresPrice: (id) => store.price(id),
  load: () => cgSaved,
  save: (data) => {
    cgTable = data;
    writeCgFile();
  },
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
const cacheTimer = setInterval(saveCache, config.sweepIntervalMs);

const shutdown = () => {
  clearInterval(cacheTimer);
  saveCache();
  poller.stop();
  fundingSampler.stop();
  depth.stop();
  spot.stop();
  fundamentals.stop();
  cache.stop();
  symbols.stop();
  stream.stop();
  void app.close().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
