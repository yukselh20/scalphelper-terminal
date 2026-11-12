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
}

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

export function loadConfig(env: Env): Config {
  return {
    port: positive(env.PORT, 8787),
    host: env.HOST || '127.0.0.1',
    httpsProxy: env.HTTPS_PROXY || env.https_proxy || undefined,
    restBase: env.BINANCE_REST || 'https://fapi.binance.com',
    // The pre-2026 base (wss://fstream.binance.com) still accepts connections but sends no data.
    wsBase: env.BINANCE_WS || 'wss://fstream.binance.com/market',
    sweepIntervalMs: positive(env.SWEEP_INTERVAL_SEC, 30) * 1000,
    selectedPollMs: positive(env.SELECTED_POLL_SEC, 5) * 1000,
    oiWindowMs: positive(env.OI_WINDOW_MIN, 15) * 60_000,
    oiRetentionMs: 60 * 60_000,
    sweepConcurrency: positive(env.SWEEP_CONCURRENCY, 10),
    backfillConcurrency: positive(env.BACKFILL_CONCURRENCY, 3),
    allowedOrigins: originList(env.ALLOWED_ORIGINS),
  };
}
