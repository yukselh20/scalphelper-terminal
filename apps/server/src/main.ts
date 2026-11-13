import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { buildApp } from './api';
import { createBinanceRest, makeProxyFetch } from './binanceRest';
import { ALL_MARKET_STREAMS, BinanceStream } from './binanceStream';
import { CandleService } from './candles';
import { loadConfig, redactUrl } from './config';
import { PriorityLimiter } from './limiter';
import { OiHistory } from './oiHistory';
import { OiPoller } from './oiPoller';
import { ReconnectingSocket } from './reconnectingSocket';
import { MarketStore } from './store';
import { SymbolService } from './symbols';

const log = (message: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${message}`);

const config = loadConfig(process.env);
const rest = createBinanceRest({ baseUrl: config.restBase, fetch: makeProxyFetch(config.httpsProxy) });
const limiter = new PriorityLimiter(config.sweepConcurrency);
const store = new MarketStore();
const symbols = new SymbolService(rest);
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

const poller = new OiPoller({ rest, limiter, symbols, store, history, config, log });
const candles = new CandleService(rest, limiter);
let restOk = false;

const app = buildApp({
  symbols,
  store,
  candles,
  poller,
  stream,
  allowedOrigins: config.allowedOrigins,
  ownHosts: ['127.0.0.1', 'localhost', '[::1]', config.host],
  health: () => ({
    ok: restOk && stream.status() === 'up',
    binance: { rest: restOk && rest.pausedUntil() < Date.now(), ws: stream.status() === 'up' },
    proxy: Boolean(config.httpsProxy),
    symbols: symbols.all().length,
    oiWindowMin: config.oiWindowMs / 60_000,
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

stream.start();
await loadSymbolsWithRetry();
symbols.startRefreshing((err) => log(`Symbol refresh failed: ${(err as Error).message}`));
poller.start();
const cacheTimer = setInterval(saveCache, config.sweepIntervalMs);

const shutdown = () => {
  clearInterval(cacheTimer);
  saveCache();
  poller.stop();
  symbols.stop();
  stream.stop();
  void app.close().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
