// Reachability check for CoinGecko, and fixture recorder.
//   npm run check:coingecko              -> prints OK/FAIL per call
//   npm run check:coingecko -- --record  -> also writes fixtures/coingecko.*.json
// Reads COINGECKO_API_KEY from the environment or <repo>/.env and sends it only as a header.
// The key's value is never printed. Uses HTTPS_PROXY when set.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { loadEnvFile } from '../apps/server/src/env';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
loadEnvFile(join(root, '.env'), process.env);

const BASE = process.env.COINGECKO_REST ?? 'https://api.coingecko.com/api/v3';
const key = process.env.COINGECKO_API_KEY || undefined;
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || undefined;
const dispatcher = proxy ? new ProxyAgent(proxy) : undefined;
const record = process.argv.includes('--record');
const fixturesDir = join(root, 'fixtures');
/** Seconds between calls: keyless access is limited to a few calls a minute. */
const GAP_MS = 6000;
let failed = false;

function save(name: string, data: unknown) {
  if (!record) return;
  mkdirSync(fixturesDir, { recursive: true });
  writeFileSync(join(fixturesDir, name), JSON.stringify(data, null, 1) + '\n');
}

/** Any text that could reach the console passes through here first. */
function scrub(text: string): string {
  return key ? text.split(key).join('***') : text;
}

async function call(label: string, path: string): Promise<{ ok: boolean; status: number; body: unknown }> {
  const started = Date.now();
  try {
    const res = await undiciFetch(BASE + path, {
      dispatcher,
      headers: key ? { 'x-cg-demo-api-key': key, accept: 'application/json' } : { accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    const text = await res.text();
    const ms = Date.now() - started;
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    if (!res.ok) {
      console.log(`FAIL  ${label.padEnd(18)} HTTP ${res.status} ${scrub(text.slice(0, 120))}  key: ${key ? 'yes' : 'no'}`);
      return { ok: false, status: res.status, body };
    }
    console.log(`OK    ${label.padEnd(18)} ${res.status} ${ms} ms  key: ${key ? 'yes' : 'no'}`);
    return { ok: true, status: res.status, body };
  } catch (err) {
    console.log(`FAIL  ${label.padEnd(18)} ${scrub((err as Error).message)}  key: ${key ? 'yes' : 'no'}`);
    return { ok: false, status: 0, body: null };
  }
}

const pause = () => new Promise((r) => setTimeout(r, GAP_MS));

console.log(`REST ${BASE}\nkey ${key ? 'yes' : 'no'}\nproxy ${proxy ? '(set)' : '(none)'}\n`);

const markets = await call('markets ids', '/coins/markets?vs_currency=usd&ids=bitcoin,pepe,worldcoin-wld');
if (markets.ok && Array.isArray(markets.body)) {
  console.log(`      ${markets.body.length} records`);
  save('coingecko.markets.json', markets.body);
} else failed = true;

await pause();
const symbols = await call('markets symbols', '/coins/markets?vs_currency=usd&symbols=btc,pepe,wld&include_tokens=top');
const supported = symbols.ok && Array.isArray(symbols.body);
if (supported) console.log(`      ${(symbols.body as unknown[]).length} records`);
// A failing symbols lookup is recorded, not fatal: the server then maps through the top pages.
save('coingecko.symbols.json', { supported, body: symbols.body });

await pause();
const coin = await call(
  'coin pepe',
  '/coins/pepe?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false',
);
if (coin.ok && coin.body && typeof coin.body === 'object') {
  const body = coin.body as { links?: { homepage?: string[] }; categories?: string[] };
  console.log(`      homepage ${body.links?.homepage?.[0] ?? '-'}, category ${body.categories?.[0] ?? '-'}`);
  save('coingecko.coin.json', coin.body);
} else failed = true;

console.log(failed ? '\nSome checks FAILED.' : `\nAll checks OK.${record ? ' Fixtures written to fixtures/.' : ''}`);
process.exit(failed ? 1 : 0);
