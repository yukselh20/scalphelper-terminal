import type { FundingSample, SymbolInfo } from '@scalphelper/shared';
import type { MarketStore } from './store';

/** About two hours of one-minute samples per symbol. */
export const FUNDING_SAMPLES = 120;
/** A rate whose mark-price frame is older than this is not sampled: the stream is down. */
export const FUNDING_STALE_MS = 90_000;
const MINUTE = 60_000;

interface Deps {
  store: Pick<MarketStore, 'funding'>;
  symbols: { all(): SymbolInfo[] };
  now?: () => number;
}

/**
 * Copies the predicted funding rate of every symbol from the store once a minute into a ring per
 * symbol. Memory only, no Binance request; the Funding trend row reads it.
 */
export class FundingSampler {
  private readonly rings = new Map<string, FundingSample[]>();
  private readonly listeners: Array<() => void> = [];
  private readonly now: () => number;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private interval: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  sample(): void {
    const now = this.now();
    const t = Math.floor(now / MINUTE) * MINUTE;
    const listed = new Set<string>();
    for (const symbol of this.deps.symbols.all()) {
      listed.add(symbol.id);
      const funding = this.deps.store.funding(symbol.id);
      if (!funding || !Number.isFinite(funding.rate) || now - funding.at > FUNDING_STALE_MS) continue;
      let ring = this.rings.get(symbol.id);
      if (!ring) this.rings.set(symbol.id, (ring = []));
      if (ring.at(-1)?.t === t) continue;
      ring.push({ t, rate: funding.rate });
      if (ring.length > FUNDING_SAMPLES) ring.splice(0, ring.length - FUNDING_SAMPLES);
    }
    for (const id of [...this.rings.keys()]) if (!listed.has(id)) this.rings.delete(id);
    for (const cb of this.listeners) cb();
  }

  /** Called after each sample (funding trend, lean and crowd alerts run then). */
  onSample(cb: () => void): void {
    this.listeners.push(cb);
  }

  /** Oldest first, a copy. */
  samples(id: string): FundingSample[] {
    return [...(this.rings.get(id) ?? [])];
  }

  /** First run at the next full minute, then every 60 s. */
  start(): void {
    this.stop();
    const now = this.now();
    const wait = Math.ceil(now / MINUTE) * MINUTE - now;
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      this.sample();
      this.interval = setInterval(() => this.sample(), MINUTE);
    }, wait);
  }

  stop(): void {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.interval) clearInterval(this.interval);
    this.startTimer = null;
    this.interval = null;
  }
}
