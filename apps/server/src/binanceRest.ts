import { ProxyAgent, fetch as undiciFetch } from 'undici';

export class BinanceHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BinanceHttpError';
  }
}

export interface BinanceRest {
  get<T = unknown>(path: string, params?: Record<string, string | number>): Promise<T>;
  /** Unix ms until which calls wait because Binance asked us to back off (0 when not paused). */
  pausedUntil(): number;
}

interface Options {
  baseUrl: string;
  fetch: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  /** Called with the `X-MBX-USED-WEIGHT-1M` header of every response that carries one. */
  onUsedWeight?: (used: number, requestStartedAtMs: number) => void;
  /** Called when Binance answers 429 or 418: every call now waits `seconds`. The budget should have prevented it. */
  onBackoff?: (status: number, path: string, seconds: number) => void;
}

const DEFAULT_BACKOFF_SEC = 30;

export function createBinanceRest(options: Options): BinanceRest {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let pausedUntil = 0;

  async function get<T>(path: string, params?: Record<string, string | number>): Promise<T> {
    const wait = pausedUntil - now();
    if (wait > 0) await sleep(wait);

    const query = params ? new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString() : '';
    const url = `${options.baseUrl}${path}${query ? `?${query}` : ''}`;
    const startedAt = now();
    const res = await options.fetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 15_000) });
    const used = res.headers.get('x-mbx-used-weight-1m');
    if (used !== null && used !== '' && Number.isFinite(Number(used))) options.onUsedWeight?.(Number(used), startedAt);
    const text = await res.text();

    if (res.status === 429 || res.status === 418) {
      const retryAfter = Number(res.headers.get('retry-after'));
      const seconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : DEFAULT_BACKOFF_SEC;
      pausedUntil = Math.max(pausedUntil, now() + seconds * 1000);
      options.onBackoff?.(res.status, path, seconds);
    }
    if (!res.ok) throw new BinanceHttpError(res.status, `Binance ${res.status} for ${path}: ${text.slice(0, 200)}`);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new BinanceHttpError(res.status, `Binance returned a non-JSON body for ${path}: ${text.slice(0, 80)}`);
    }
  }

  return { get, pausedUntil: () => pausedUntil };
}

/** fetch that goes through an HTTPS proxy when one is configured. */
export function makeProxyFetch(httpsProxy?: string): typeof fetch {
  if (!httpsProxy) return fetch;
  const dispatcher = new ProxyAgent(httpsProxy);
  return ((input: any, init?: any) => undiciFetch(input, { ...init, dispatcher })) as unknown as typeof fetch;
}
