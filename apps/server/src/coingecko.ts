/**
 * CoinGecko HTTP client with its own limits: calls one at a time with a gap between their starts,
 * a monthly call cap counted by the caller's file, and a back-off after 429.
 *
 * The API key is sent only as the `x-cg-demo-api-key` header. It never appears in a URL, a log
 * line or an error: error messages are built from the status and the path alone.
 */

export class CoinGeckoError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'CoinGeckoError';
  }
}

/** `month` = 'YYYY-MM' (UTC). */
export interface CgUsage {
  month: string;
  used: number;
}

export interface CoinGeckoOptions {
  fetch: typeof fetch;
  /** Default https://api.coingecko.com/api/v3. */
  baseUrl?: string;
  apiKey?: string;
  monthlyCap: number;
  /** Least time between the starts of two calls. Default 6,000 ms. */
  minGapMs?: number;
  usage: CgUsage;
  /** Called after every counted call (one CoinGecko answered); the caller persists it. */
  onUsage(usage: CgUsage): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (m: string) => void;
}

export interface CoinGecko {
  get(path: string, params: Record<string, string>): Promise<unknown>;
  used(): { used: number; cap: number };
}

const MIN_BACKOFF_S = 60;

export function createCoinGecko(options: CoinGeckoOptions): CoinGecko {
  const base = options.baseUrl ?? 'https://api.coingecko.com/api/v3';
  const gap = options.minGapMs ?? 6000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let key = options.apiKey || undefined;
  let usage: CgUsage = { ...options.usage };
  let lastStart = -Infinity;
  let pausedUntil = 0;
  let chain: Promise<unknown> = Promise.resolve();

  const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);
  const rollMonth = () => {
    const month = monthOf(now());
    if (usage.month !== month) {
      usage = { month, used: 0 };
      options.onUsage({ ...usage });
    }
  };
  const atCap = () => {
    rollMonth();
    return usage.used >= options.monthlyCap;
  };

  async function call(path: string, params: Record<string, string>, retried: boolean): Promise<unknown> {
    if (atCap()) throw new CoinGeckoError(0, 'monthly cap reached');
    const wait = Math.max(lastStart + gap, pausedUntil) - now();
    if (wait > 0) await sleep(wait);
    if (atCap()) throw new CoinGeckoError(0, 'monthly cap reached');
    lastStart = now();

    const query = new URLSearchParams(params).toString();
    const url = `${base}${path}${query ? `?${query}` : ''}`;
    const usedKey = key;
    const headers: Record<string, string> = { accept: 'application/json' };
    if (usedKey) headers['x-cg-demo-api-key'] = usedKey;
    let res: Response;
    try {
      res = await options.fetch(url, { headers });
    } catch {
      // The underlying message is dropped on purpose: it could quote the request.
      throw new CoinGeckoError(0, `CoinGecko ${path}: network error`);
    }
    // Counted once CoinGecko has answered, whatever the status: a call that never got there is not.
    rollMonth();
    usage = { month: usage.month, used: usage.used + 1 };
    options.onUsage({ ...usage });
    if (res.status === 429) {
      const seconds = Math.max(MIN_BACKOFF_S, Number(res.headers.get('retry-after')) || 0);
      pausedUntil = now() + seconds * 1000;
      throw new CoinGeckoError(429, `CoinGecko ${path}: 429, pausing ${seconds} s`);
    }
    if ((res.status === 401 || res.status === 403) && usedKey && !retried) {
      key = undefined;
      options.log?.('CoinGecko refused the API key; continuing without a key.');
      return call(path, params, true);
    }
    if (!res.ok) throw new CoinGeckoError(res.status, `CoinGecko ${path}: HTTP ${res.status}`);
    try {
      return await res.json();
    } catch {
      throw new CoinGeckoError(res.status, `CoinGecko ${path}: answer is not JSON`);
    }
  }

  return {
    get(path, params) {
      const result = chain.then(() => call(path, params, false));
      chain = result.catch(() => {});
      return result;
    },
    used() {
      rollMonth();
      return { used: usage.used, cap: options.monthlyCap };
    },
  };
}
