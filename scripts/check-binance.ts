// Reachability check for Binance USD-M futures, and fixture recorder.
//   npm run check:binance              -> prints OK/FAIL per endpoint
//   npm run check:binance -- --record  -> also writes fixtures/*.json
// Uses HTTPS_PROXY when set. This is the only code allowed to call live Binance for fixtures.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import WebSocket from 'ws';

const REST = process.env.BINANCE_REST ?? 'https://fapi.binance.com';
const WS = process.env.BINANCE_WS ?? 'wss://fstream.binance.com/market';
const WS_PUBLIC = process.env.BINANCE_WS_PUBLIC ?? 'wss://fstream.binance.com/public';
const SPOT_REST = process.env.BINANCE_SPOT_REST ?? 'https://api.binance.com';
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || undefined;
const record = process.argv.includes('--record');
const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const dispatcher = proxy ? new ProxyAgent(proxy) : undefined;

const KEEP = ['BTCUSDT', 'ETHUSDT', 'WLDUSDT', '1000PEPEUSDT', 'SOLUSDT'];
let failed = false;
/** Header deltas per call, for fixtures/weights.json. Run with the dev server stopped: other traffic on this IP distorts them. */
const weightCalls: { path: string; params: Record<string, string>; usedBefore: number | null; usedAfter: number | null }[] = [];
let lastUsed: number | null = null;

function save(name: string, data: unknown) {
  if (!record) return;
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(join(fixturesDir, name), JSON.stringify(data, null, 1) + '\n');
}

async function rest(label: string, path: string, base = REST): Promise<any> {
  const started = Date.now();
  try {
    const res = await undiciFetch(base + path, { dispatcher, signal: AbortSignal.timeout(20000) });
    const body = await res.text();
    const ms = Date.now() - started;
    if (!res.ok) throw new Error(`HTTP ${res.status} ${body.slice(0, 120)}`);
    const header = res.headers.get('x-mbx-used-weight-1m');
    const used = header == null ? null : Number(header);
    const [pathname, query = ''] = path.split('?');
    // Spot weight is a separate limit: never mix it into the futures deltas.
    const futures = base === REST;
    if (futures) weightCalls.push({ path: pathname!, params: Object.fromEntries(new URLSearchParams(query)), usedBefore: used == null ? null : lastUsed, usedAfter: used });
    const delta = futures && used != null && lastUsed != null ? ` (+${used - lastUsed})` : '';
    if (futures && used != null) lastUsed = used;
    console.log(`OK    ${label.padEnd(18)} ${res.status} ${ms} ms  weight=${header ?? '-'}${delta}`);
    return JSON.parse(body);
  } catch (err) {
    failed = true;
    console.log(`FAIL  ${label.padEnd(18)} ${(err as Error).message}`);
    return null;
  }
}

function trimExchangeInfo(info: any) {
  const symbols: any[] = info.symbols;
  const picked = new Map<string, any>();
  const add = (s: any) => s && picked.set(s.symbol, s);
  for (const name of KEEP) add(symbols.find((s) => s.symbol === name));
  add(symbols.find((s) => s.quoteAsset === 'USDC' && s.contractType === 'PERPETUAL'));
  add(symbols.find((s) => s.status !== 'TRADING'));
  add(symbols.find((s) => !String(s.contractType).endsWith('PERPETUAL')));
  add(symbols.find((s) => s.contractType !== 'PERPETUAL' && String(s.contractType).endsWith('PERPETUAL')));
  return { ...info, symbols: [...picked.values()] };
}

async function wsCheck(names: string[]) {
  const streams = ['!ticker@arr', '!markPrice@arr@1s', 'btcusdt@kline_1m'];
  const url = `${WS}/stream?streams=${streams.join('/')}`;
  const started = Date.now();
  const firstAt = new Map<string, number>();
  const merged = new Map<string, Map<string, any>>(); // array streams: latest entry per symbol
  const single = new Map<string, any>();
  const frames = new Map<string, number>();
  await new Promise<void>((resolve) => {
    const socket = new WebSocket(url, { agent: proxy ? new HttpsProxyAgent(proxy) : undefined });
    // Array streams arrive in partial frames, so listen for a few seconds and merge.
    const timer = setTimeout(() => socket.close(), 8000);
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (!msg.stream) return;
      if (!firstAt.has(msg.stream)) firstAt.set(msg.stream, Date.now() - started);
      frames.set(msg.stream, (frames.get(msg.stream) ?? 0) + 1);
      if (Array.isArray(msg.data)) {
        const bySymbol = merged.get(msg.stream) ?? new Map<string, any>();
        for (const d of msg.data) bySymbol.set(d.s, d);
        merged.set(msg.stream, bySymbol);
      } else single.set(msg.stream, msg);
    });
    socket.on('error', (err) => console.log(`      ws error: ${err.message}`));
    socket.on('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  for (const stream of streams) {
    if (!firstAt.has(stream)) {
      failed = true;
      console.log(`FAIL  ws ${stream.padEnd(18)} no frame within 8 s (${url})`);
      continue;
    }
    const bySymbol = merged.get(stream);
    console.log(`OK    ws ${stream.padEnd(18)} first frame ${firstAt.get(stream)} ms, ${frames.get(stream)} frames${bySymbol ? `, ${bySymbol.size} symbols` : ''}`);
    const file = stream.includes('ticker') ? 'ws.ticker.json' : stream.includes('markPrice') ? 'ws.markPrice.json' : 'ws.kline.json';
    if (bySymbol) save(file, { stream, data: names.map((n) => bySymbol.get(n)).filter(Boolean) });
    else save(file, single.get(stream));
  }
}

/**
 * Order book: open the `/public` diff stream first, then ask for the snapshot, so the fixture holds
 * events from both sides of it (the 5 before the request and the first 40 after).
 */
async function depthCheck() {
  const stream = '1000pepeusdt@depth@500ms';
  const url = `${WS_PUBLIC}/stream?streams=${stream}`;
  const events: any[] = [];
  let requestedAt = -1;
  let snapshot: any = null;
  await new Promise<void>((resolve) => {
    const socket = new WebSocket(url, { agent: proxy ? new HttpsProxyAgent(proxy) : undefined });
    const timer = setTimeout(() => socket.close(), 40000);
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.stream !== stream) return;
      events.push(msg.data);
      if (events.length === 5 && requestedAt < 0) {
        requestedAt = events.length;
        const before = lastUsed;
        void rest('depth snapshot', '/fapi/v1/depth?symbol=1000PEPEUSDT&limit=1000').then((body) => {
          snapshot = body;
          if (body && lastUsed != null && before != null) console.log(`      depth limit=1000 weight +${lastUsed - before}`);
        });
      }
      if (requestedAt >= 0 && events.length >= requestedAt + 40 && snapshot) socket.close();
    });
    socket.on('error', (err) => console.log(`      ws error: ${err.message}`));
    socket.on('close', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  const kept = events.slice(Math.max(0, requestedAt - 5), requestedAt + 40);
  const id = Number(snapshot?.lastUpdateId);
  // Binance: the first event to apply has U <= lastUpdateId and u >= lastUpdateId.
  const bridged = kept.some((e) => e.U <= id && e.u >= id);
  if (!snapshot || kept.length < 45 || !bridged) failed = true;
  console.log(
    `${snapshot && kept.length >= 45 && bridged ? 'OK  ' : 'FAIL'}  ws ${stream.padEnd(18)} ${kept.length} events kept, snapshot ${snapshot ? `${snapshot.bids.length}/${snapshot.asks.length} levels` : 'missing'}, ${bridged ? 'an event bridges the snapshot' : 'no event bridges the snapshot'} (${url})`,
  );
  if (snapshot) save('depth.snapshot.1000PEPEUSDT.json', snapshot);
  if (kept.length > 0) save('ws.depth.1000PEPEUSDT.json', { events: kept });
}

const SPOT_KEEP = ['BTCUSDT', 'ETHUSDT', 'PEPEUSDT', 'SOLUSDT', 'WLDUSDT'];

async function spotCheck() {
  const prices = await rest('spot ticker/price', '/api/v3/ticker/price', SPOT_REST);
  if (!Array.isArray(prices)) return;
  console.log(`      ${prices.length} spot symbols`);
  save('spot.tickerPrice.json', prices.filter((p: any) => SPOT_KEEP.includes(p.symbol)));
}

console.log(`REST ${REST}\nWS   ${WS}\nWS public ${WS_PUBLIC}\nspot ${SPOT_REST}\nproxy ${proxy ?? '(none)'}\n`);
await rest('ping', '/fapi/v1/ping');
const info = await rest('exchangeInfo', '/fapi/v1/exchangeInfo');
let names = KEEP;
if (info) {
  const trimmed = trimExchangeInfo(info);
  names = trimmed.symbols.map((s: any) => s.symbol);
  const perps = info.symbols.filter((s: any) => s.status === 'TRADING' && s.quoteAsset === 'USDT' && String(s.contractType).endsWith('PERPETUAL'));
  console.log(`      ${info.symbols.length} symbols, ${perps.length} trading USDT perpetuals, contract types: ${[...new Set(info.symbols.map((s: any) => s.contractType))].join(', ')}`);
  save('exchangeInfo.json', trimmed);
}
const funding = await rest('fundingInfo', '/fapi/v1/fundingInfo');
if (funding) save('fundingInfo.json', funding.filter((f: any) => names.includes(f.symbol)).concat(funding.slice(0, 3)));
const oi = await rest('openInterest', '/fapi/v1/openInterest?symbol=BTCUSDT');
if (oi) save('openInterest.BTCUSDT.json', oi);
const hist = await rest('openInterestHist', '/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=4');
if (hist) save('openInterestHist.BTCUSDT.5m.json', hist);
const klines = await rest('klines', '/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=50');
if (klines) save('klines.BTCUSDT.1h.json', klines);
await rest('klines 1M', '/fapi/v1/klines?symbol=BTCUSDT&interval=1M&limit=2');
// Kline weight depends on `limit`; record each tier (Milestone 2 budget).
for (const limit of [99, 100, 499, 500, 1000, 1500]) {
  const bars = await rest(`klines limit=${limit}`, `/fapi/v1/klines?symbol=BTCUSDT&interval=1h&limit=${limit}`);
  if (bars && limit === 1000) save('klines.BTCUSDT.1h.1000.json', bars);
}
const pepe = await rest('klines 1000PEPE', '/fapi/v1/klines?symbol=1000PEPEUSDT&interval=5m&limit=120');
if (pepe) save('klines.1000PEPEUSDT.5m.json', pepe);
await rest('openInterest #2', '/fapi/v1/openInterest?symbol=ETHUSDT');
await rest('exchangeInfo #2', '/fapi/v1/exchangeInfo');
await rest('fundingInfo #2', '/fapi/v1/fundingInfo');
const page = await rest('oiHist 500', '/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=500');
// A deepened pane pages back with endTime alone: the answer must be the 500 points just before it.
if (Array.isArray(page) && page.length > 0) {
  const first = Number(page[0].timestamp);
  const older = await rest('oiHist older page', `/futures/data/openInterestHist?symbol=BTCUSDT&period=5m&limit=500&endTime=${first - 1}`);
  if (Array.isArray(older)) {
    const newest = Number(older.at(-1)?.timestamp);
    const ok = older.length > 0 && older.every((p: any) => Number(p.timestamp) < first) && newest === first - 300_000;
    if (!ok) failed = true;
    console.log(`${ok ? 'OK  ' : 'FAIL'}  older OI page: ${older.length} points, newest ${new Date(newest).toISOString()} (want ${new Date(first - 300_000).toISOString()})`);
  }
}
// Milestone 3: positioning ratios (all /futures/data/*, one limit of 1,000 requests per 5 minutes).
const RATIO_PATHS = {
  longShort: '/futures/data/globalLongShortAccountRatio',
  topTraders: '/futures/data/topLongShortPositionRatio',
  exposure: '/futures/data/takerlongshortRatio',
} as const;
for (const [kind, path] of Object.entries(RATIO_PATHS)) {
  const points = await rest(`ratio ${kind} 5m`, `${path}?symbol=BTCUSDT&period=5m&limit=289`);
  if (Array.isArray(points)) {
    console.log(`      ${points.length} points`);
    save(`ratio.${kind}.BTCUSDT.5m.json`, points);
  }
}
const hourly = await rest('ratio longShort 1h', `${RATIO_PATHS.longShort}?symbol=BTCUSDT&period=1h&limit=168`);
if (Array.isArray(hourly)) {
  console.log(`      ${hourly.length} points`);
  save('ratio.longShort.BTCUSDT.1h.json', hourly);
}
const limitRule = info?.rateLimits?.find((r: any) => r.rateLimitType === 'REQUEST_WEIGHT' && r.interval === 'MINUTE');
save('weights.json', { recordedAt: new Date().toISOString(), limit: limitRule?.limit ?? null, calls: weightCalls.filter((c) => c.usedBefore != null || c.usedAfter == null) });
await wsCheck(names);
await depthCheck();
await spotCheck();

console.log(failed ? '\nSome checks FAILED.' : `\nAll checks OK.${record ? ' Fixtures written to fixtures/.' : ''}`);
process.exit(failed ? 1 : 0);
