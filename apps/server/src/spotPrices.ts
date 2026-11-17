import { splitMultiplier, type SymbolInfo } from '@scalphelper/shared';

export const SPOT_POLL_MS = 5000;
/** A spot match more than this far from the futures price is another token with the same ticker. */
export const PRICE_GUARD = 0.15;
/** Pause after a 429 / 418 without a Retry-After header. */
const DEFAULT_PAUSE_S = 60;

interface Deps {
  fetch: typeof fetch;
  /** GET {baseUrl}/api/v3/ticker/price: every spot symbol in one answer (weight 4 on the spot limit). */
  baseUrl: string;
  symbols: { all(): SymbolInfo[] };
  /** The futures last price (store row). */
  futuresPrice(id: string): number | null;
  now?: () => number;
  log?: (m: string) => void;
}

/**
 * Spot prices of the Market Overview coins, from one all-symbols REST call every 5 s while any coin
 * is shown. Reported in the futures contract's units (spot × multiplier), or null for no market.
 */
export class SpotPrices {
  private coins: string[] = [];
  private readonly listeners: ((id: string, price: number | null) => void)[] = [];
  /** What each shown coin was last reported as. */
  private readonly reported = new Map<string, number | null>();
  private prices: Map<string, number> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private pausedUntil = 0;
  private failing = false;
  private readonly now: () => number;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  /** Polling runs only while the list holds a coin that has a spot lookup. */
  setCoins(ids: string[]): void {
    const next = [...new Set(ids)];
    for (const id of this.reported.keys()) if (!next.includes(id)) this.reported.delete(id);
    const added = next.filter((id) => !this.coins.includes(id));
    this.coins = next;
    // Coins that need no lookup, or a lookup we already have, are answered at once.
    for (const id of added) {
      const info = this.info(id);
      if (!info || info.kind === 'tradfi' || this.prices) this.report(id);
    }
    const needsPoll = this.coins.some((id) => this.info(id)?.kind === 'crypto');
    if (needsPoll && this.timer === null) {
      this.timer = setInterval(() => void this.poll(), SPOT_POLL_MS);
      void this.poll();
    } else if (!needsPoll && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
      // However old it gets from here, a later coin must wait for a fresh list.
      this.prices = null;
    }
  }

  /** What `id` was last reported as; undefined when it has not been reported since it was added. */
  current(id: string): number | null | undefined {
    return this.reported.has(id) ? this.reported.get(id)! : undefined;
  }

  onPrice(cb: (id: string, price: number | null) => void): void {
    this.listeners.push(cb);
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.coins = [];
    this.reported.clear();
    this.prices = null;
  }

  private info(id: string): SymbolInfo | undefined {
    return this.deps.symbols.all().find((s) => s.id === id);
  }

  private async poll(): Promise<void> {
    if (this.inFlight || this.now() <= this.pausedUntil) return;
    this.inFlight = true;
    try {
      const res = await this.deps.fetch(`${this.deps.baseUrl}/api/v3/ticker/price`);
      if (res.status === 429 || res.status === 418) {
        const seconds = Number(res.headers.get('retry-after'));
        this.pausedUntil = this.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_PAUSE_S) * 1000;
        this.fail(`Binance spot answered ${res.status}; spot prices pause.`);
        return;
      }
      if (!res.ok) {
        this.fail(`Binance spot answered ${res.status}.`);
        return;
      }
      const body: unknown = await res.json();
      if (!Array.isArray(body)) {
        this.fail('Binance spot sent an unexpected answer.');
        return;
      }
      const prices = new Map<string, number>();
      for (const row of body) {
        const price = Number(row?.price);
        if (typeof row?.symbol === 'string' && Number.isFinite(price) && price > 0) prices.set(row.symbol, price);
      }
      this.prices = prices;
      this.failing = false;
      for (const id of this.coins) this.report(id);
    } catch (err) {
      this.fail(`Spot prices failed: ${(err as Error).message}`);
    } finally {
      this.inFlight = false;
    }
  }

  /** The last value stays; the log says so once until a call succeeds again. */
  private fail(message: string): void {
    if (!this.failing) this.deps.log?.(message);
    this.failing = true;
  }

  private value(id: string): number | null {
    const info = this.info(id);
    if (!info || info.kind === 'tradfi' || !this.prices) return null;
    const { asset, multiplier } = splitMultiplier(info.base);
    const spot = this.prices.get(`${asset}${info.quote}`);
    if (spot === undefined) return null;
    const price = spot * multiplier;
    const futures = this.deps.futuresPrice(id);
    if (futures === null || !(futures > 0) || Math.abs(price - futures) / futures > PRICE_GUARD) return null;
    return price;
  }

  private report(id: string): void {
    const price = this.value(id);
    if (this.reported.has(id) && this.reported.get(id) === price) return;
    this.reported.set(id, price);
    for (const listener of this.listeners) listener(id, price);
  }
}
