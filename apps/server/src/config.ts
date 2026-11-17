import { fileURLToPath } from 'node:url';
import { LANES, type Ceilings, type Lane } from './budget';

export interface Config {
  port: number;
  host: string;
  httpsProxy: string | undefined;
  restBase: string;
  wsBase: string;
  sweepIntervalMs: number;
  selectedPollMs: number;
  oiWindowMs: number;
  oiRetentionMs: number;
  sweepConcurrency: number;
  backfillConcurrency: number;
  /** Browser origins allowed to open the WebSocket. */
  allowedOrigins: string[];
  /** How far each lane may fill Binance's limits (fractions). Env: CEIL_WEIGHT_<LANE>, CEIL_OIHIST_<LANE>, in percent. */
  ceilings: Ceilings;
  /** Where workspace.json and its backup live. Env: DATA_DIR. */
  dataDir: string;
  /** The futures socket base that serves depth streams. Env: BINANCE_WS_PUBLIC. */
  publicWsBase: string;
  /** Binance spot REST base, for the spot price list. Env: BINANCE_SPOT_REST. */
  spotRestBase: string;
  /** CoinGecko Demo key, sent only as a request header and never logged. Env: COINGECKO_API_KEY. */
  coingeckoApiKey: string | undefined;
  /** Our own monthly CoinGecko call cap. Env: COINGECKO_MONTHLY_CAP. */
  coingeckoMonthlyCap: number;
  /** Half-width of the order book band in percent of mid. Env: DEPTH_BAND_PCT. */
  depthBandPct: number;
}

/** `<repo>/.data`, next to the `.cache` folder of the OI cache. */
const DEFAULT_DATA_DIR = fileURLToPath(new URL('../../../.data', import.meta.url));

type Env = Record<string, string | undefined>;

function positive(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(n) && n > 0 ? n : fallback;
}

export const DEFAULT_ALLOWED_ORIGINS = ['http://127.0.0.1:5173', 'http://localhost:5173'];

function originList(value: string | undefined): string[] {
  const list = (value ?? '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  return list.length > 0 ? list : [...DEFAULT_ALLOWED_ORIGINS];
}

const DEFAULT_CEILINGS: Ceilings = {
  // Alert fetches have the preload lane's ceilings and wait behind the browser's own preloads.
  weight: { active: 0.95, reference: 0.9, preload: 0.85, alerts: 0.85, sweep: 0.8, backfill: null },
  oiHist: { active: 0.9, reference: 0.85, preload: 0.6, alerts: 0.6, sweep: null, backfill: 0.4 },
};

function ceilings(env: Env): Ceilings {
  const read = (prefix: string, defaults: Record<Lane, number | null>) => {
    const out = { ...defaults };
    for (const lane of LANES) {
      if (defaults[lane] === null) continue;
      const percent = Number(env[`${prefix}_${lane.toUpperCase()}`]);
      if (Number.isFinite(percent) && percent > 0 && percent <= 100) out[lane] = percent / 100;
    }
    return out;
  };
  return { weight: read('CEIL_WEIGHT', DEFAULT_CEILINGS.weight), oiHist: read('CEIL_OIHIST', DEFAULT_CEILINGS.oiHist) };
}

/** A proxy URL that is safe to print: credentials are replaced. */
export function redactUrl(value: string): string {
  try {
    const url = new URL(value);
    if (!/^(https?|socks[45]?h?):$/.test(url.protocol)) return '(set)';
    if (!url.username && !url.password) return value;
    return `${url.protocol}//***@${url.host}${url.pathname === '/' ? '' : url.pathname}`;
  } catch {
    return '(set)';
  }
}

export function loadConfig(env: Env): Config {
  const oiWindowMs = positive(env.OI_WINDOW_MIN, 15) * 60_000;
  return {
    port: positive(env.PORT, 8787),
    host: env.HOST || '127.0.0.1',
    httpsProxy: env.HTTPS_PROXY || env.https_proxy || undefined,
    restBase: env.BINANCE_REST || 'https://fapi.binance.com',
    // The pre-2026 base (wss://fstream.binance.com) still accepts connections but sends no data.
    wsBase: env.BINANCE_WS || 'wss://fstream.binance.com/market',
    sweepIntervalMs: positive(env.SWEEP_INTERVAL_SEC, 30) * 1000,
    selectedPollMs: positive(env.SELECTED_POLL_SEC, 5) * 1000,
    oiWindowMs,
    // Must reach back past the window, or the change column could never be computed.
    oiRetentionMs: Math.max(60 * 60_000, oiWindowMs + 10 * 60_000),
    sweepConcurrency: positive(env.SWEEP_CONCURRENCY, 10),
    backfillConcurrency: positive(env.BACKFILL_CONCURRENCY, 3),
    allowedOrigins: originList(env.ALLOWED_ORIGINS),
    ceilings: ceilings(env),
    dataDir: env.DATA_DIR || DEFAULT_DATA_DIR,
    // Depth and bookTicker streams are sent only on /public, never on /market.
    publicWsBase: env.BINANCE_WS_PUBLIC || 'wss://fstream.binance.com/public',
    depthBandPct: positive(env.DEPTH_BAND_PCT, 1),
    spotRestBase: env.BINANCE_SPOT_REST || 'https://api.binance.com',
    coingeckoApiKey: env.COINGECKO_API_KEY || undefined,
    coingeckoMonthlyCap: positive(env.COINGECKO_MONTHLY_CAP, 8000),
  };
}
