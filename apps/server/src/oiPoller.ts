import { toBinanceSymbol, type SymbolInfo } from '@scalphelper/shared';
import { BinanceHttpError, type BinanceRest } from './binanceRest';
import type { Budget } from './budget';
import { budgetedGet } from './candles';
import type { Config } from './config';
import { PriorityLimiter } from './limiter';
import type { OiHistory } from './oiHistory';
import type { MarketStore } from './store';

interface Deps {
  rest: BinanceRest;
  /** Every Binance call waits here for room in its lane: fast polls first, the sweep and backfill last. */
  budget: Budget;
  symbols: { all(): SymbolInfo[] };
  store: MarketStore;
  history: OiHistory;
  config: Pick<Config, 'sweepIntervalMs' | 'selectedPollMs' | 'backfillConcurrency'>;
  now?: () => number;
  log?: (message: string) => void;
}

type FastListener = (id: string, tMs: number, oiCoins: number) => void;

const isBackoff = (err: unknown) => err instanceof BinanceHttpError && (err.status === 429 || err.status === 418);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** The sweep's requests are spread over this share of its interval, leaving slack for slow answers. */
const SWEEP_SPREAD = 0.9;

/**
 * Keeps open interest fresh: a background sweep over every symbol, a one-off startup backfill of
 * recent history (so "OI change" works right after a restart), and a fast poll of the symbols
 * that are on screen.
 */
export class OiPoller {
  private readonly now: () => number;
  private readonly listeners: FastListener[] = [];
  private fast: string[] = [];
  /** Fast symbols that only reference panels show. */
  private reference = new Set<string>();
  private readonly sweepListeners: Array<() => void> = [];
  private sweeping = false;
  private readonly polling = new Set<string>();
  private timers: NodeJS.Timeout[] = [];
  private stopped = false;
  private sweepStartedAt: number | null = null;
  private lastPeriodMs: number | null = null;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  /**
   * One pass over every symbol. With `paced`, requests are launched evenly across the sweep interval
   * instead of all at once, so the sweep never spikes the used weight.
   */
  async sweepOnce(paced = false): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const { rest, budget, store, history } = this.deps;
      const symbols = this.deps.symbols.all();
      const gap = paced && symbols.length > 0 ? (this.deps.config.sweepIntervalMs * SWEEP_SPREAD) / symbols.length : 0;
      let failures = 0;
      const started = Date.now();
      const jobs: Promise<void>[] = [];
      for (let i = 0; i < symbols.length; i++) {
        const symbol = symbols[i]!;
        // Aim at each request's own moment rather than sleeping a fixed gap: timers run late, and
        // 750 small delays would add seconds to every sweep.
        const due = started + i * gap - Date.now();
        if (due > 1) await sleep(due);
        if (paced && this.stopped) break;
        jobs.push(
          budgetedGet<any>(rest, budget, 'sweep', '/fapi/v1/openInterest', { symbol: toBinanceSymbol(symbol.id) })
            .then((body) => {
              const oi = Number(body?.openInterest);
              if (!Number.isFinite(oi)) throw new Error('unexpected openInterest response');
              const now = this.now();
              store.applyOi(symbol.id, oi);
              history.add(symbol.id, now, oi);
              store.applyOiChg(symbol.id, history.changePct(symbol.id, now));
            })
            .catch(() => {
              failures++;
            }),
        );
      }
      await Promise.all(jobs);
      if (failures > 0) this.deps.log?.(`OI sweep: ${failures} symbols failed, previous values kept`);
      this.expireStale();
    } finally {
      this.sweeping = false;
    }
    this.tellSweep();
  }

  /** Called after each sweep and each fast poll: the OI history has new samples (OI change alerts). */
  onSweep(cb: () => void): void {
    this.sweepListeners.push(cb);
  }

  private tellSweep(): void {
    for (const cb of this.sweepListeners) {
      try {
        cb();
      } catch (err) {
        this.deps.log?.(`OI listener failed: ${(err as Error).message}`);
      }
    }
  }

  /**
   * Re-checks every symbol after a sweep, including the ones whose request failed. Without this a
   * REST outage or ban would leave the last OI and OI change on screen looking current for as long
   * as it lasts (the price stream keeps running, so OI in USD would even keep moving).
   */
  private expireStale(): void {
    const { store, history } = this.deps;
    const now = this.now();
    for (const symbol of this.deps.symbols.all()) {
      store.applyOiChg(symbol.id, history.changePct(symbol.id, now));
      if (store.oiCoins(symbol.id) != null && history.isStale(symbol.id, now)) store.applyOi(symbol.id, null);
    }
  }

  /** Seeds the history from Binance's 5-minute OI history for symbols that do not cover the window yet. */
  async backfill(): Promise<void> {
    const { rest, budget, store, history } = this.deps;
    const gate = new PriorityLimiter(this.deps.config.backfillConcurrency);
    const todo = this.deps.symbols.all().filter((s) => !history.coversWindow(s.id, this.now()));
    let aborted = false;
    await Promise.all(
      todo.map((symbol) =>
        gate.run(async () => {
          if (aborted) return;
          // The backfill may use only a share of the OI-history limit; charts need the rest.
          if (!budget.hasRoom('backfill', { budget: 'oiHist' })) {
            aborted = true;
            this.deps.log?.('OI backfill stopped at its share of the OI-history limit. Remaining symbols fill in from the live sweep.');
            return;
          }
          try {
            const body = await budgetedGet<any>(rest, budget, 'backfill', '/futures/data/openInterestHist', { symbol: toBinanceSymbol(symbol.id), period: '5m', limit: 4 });
            if (!Array.isArray(body)) return;
            for (const point of body) history.add(symbol.id, Number(point?.timestamp), Number(point?.sumOpenInterest));
            store.applyOiChg(symbol.id, history.changePct(symbol.id, this.now()));
          } catch (err) {
            if (isBackoff(err) && !aborted) {
              aborted = true;
              this.deps.log?.('OI backfill stopped: Binance asked us to slow down. Remaining symbols fill in from the live sweep.');
            }
          }
        }, 'low'),
      ),
    );
  }

  /** The symbols on screen: each is polled every few seconds and reported to the listeners. */
  setFast(ids: string[], reference: string[] = []): void {
    this.fast = [...new Set(ids)];
    this.reference = new Set(reference);
  }

  onFastOi(listener: FastListener): void {
    this.listeners.push(listener);
  }

  async pollFast(): Promise<void> {
    if (this.fast.length === 0) return;
    await Promise.all(this.fast.map((id) => this.pollOne(id)));
    this.tellSweep();
  }

  private async pollOne(id: string): Promise<void> {
    if (this.polling.has(id)) return;
    const { rest, budget, store, history } = this.deps;
    this.polling.add(id);
    try {
      const lane = this.reference.has(id) ? 'reference' : 'active';
      const body = await budgetedGet<any>(rest, budget, lane, '/fapi/v1/openInterest', { symbol: toBinanceSymbol(id) });
      const oi = Number(body?.openInterest);
      if (!Number.isFinite(oi) || !this.fast.includes(id)) return;
      const now = this.now();
      store.applyOi(id, oi);
      history.add(id, now, oi);
      store.applyOiChg(id, history.changePct(id, now));
      for (const listener of this.listeners) listener(id, now, oi);
    } catch {
      // Keep the last value; the next poll tries again.
    } finally {
      this.polling.delete(id);
    }
  }

  /** How long a sweep is meant to take and how long the latest one took (or is taking). */
  sweepStats(): { targetSec: number; actualSec: number } {
    const target = this.deps.config.sweepIntervalMs;
    const running = this.sweepStartedAt != null ? this.now() - this.sweepStartedAt : 0;
    const actual = Math.max(this.lastPeriodMs ?? target, running);
    return { targetSec: target / 1000, actualSec: Math.round(actual / 100) / 10 };
  }

  /** Sweeps back to back: the next starts one interval after the last started, or when it finishes if that is later. */
  private async sweepLoop(): Promise<void> {
    while (!this.stopped) {
      const started = this.now();
      this.sweepStartedAt = started;
      await this.sweepOnce(true);
      if (this.stopped) return;
      const wait = started + this.deps.config.sweepIntervalMs - this.now();
      if (wait > 0) await sleep(wait);
      this.lastPeriodMs = this.now() - started;
    }
  }

  start(): void {
    this.stopped = false;
    void this.backfill();
    void this.sweepLoop();
    this.timers.push(setInterval(() => void this.pollFast(), this.deps.config.selectedPollMs));
  }

  stop(): void {
    this.stopped = true;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }
}
