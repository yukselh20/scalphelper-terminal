import { toBinanceSymbol, type SymbolInfo } from '@scalphelper/shared';
import { BinanceHttpError, type BinanceRest } from './binanceRest';
import type { Config } from './config';
import { PriorityLimiter } from './limiter';
import type { OiHistory } from './oiHistory';
import type { MarketStore } from './store';

interface Deps {
  rest: BinanceRest;
  /** Shared limiter for all Binance REST calls, so chart requests can jump ahead of polling. */
  limiter: PriorityLimiter;
  symbols: { all(): SymbolInfo[] };
  store: MarketStore;
  history: OiHistory;
  config: Pick<Config, 'sweepIntervalMs' | 'selectedPollMs' | 'backfillConcurrency'>;
  now?: () => number;
  log?: (message: string) => void;
}

type SelectedListener = (id: string, tMs: number, oiCoins: number) => void;

const isBackoff = (err: unknown) => err instanceof BinanceHttpError && (err.status === 429 || err.status === 418);

/**
 * Keeps open interest fresh: a low-priority sweep over every symbol, a one-off startup backfill of
 * recent history (so "OI change" works right after a restart), and a fast poll of the selected symbol.
 */
export class OiPoller {
  private readonly now: () => number;
  private readonly listeners: SelectedListener[] = [];
  private selected: string | null = null;
  private sweeping = false;
  private polling = false;
  private timers: NodeJS.Timeout[] = [];

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  async sweepOnce(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const { rest, limiter, store, history } = this.deps;
      let failures = 0;
      await Promise.all(
        this.deps.symbols.all().map((symbol) =>
          limiter
            .run(() => rest.get<any>('/fapi/v1/openInterest', { symbol: toBinanceSymbol(symbol.id) }), 'low')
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
        ),
      );
      if (failures > 0) this.deps.log?.(`OI sweep: ${failures} symbols failed, previous values kept`);
      this.expireStale();
    } finally {
      this.sweeping = false;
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
    const { rest, limiter, store, history } = this.deps;
    const gate = new PriorityLimiter(this.deps.config.backfillConcurrency);
    const todo = this.deps.symbols.all().filter((s) => !history.coversWindow(s.id, this.now()));
    let aborted = false;
    await Promise.all(
      todo.map((symbol) =>
        gate.run(async () => {
          if (aborted) return;
          try {
            const body = await limiter.run(
              () => rest.get<any>('/futures/data/openInterestHist', { symbol: toBinanceSymbol(symbol.id), period: '5m', limit: 4 }),
              // Above the sweep (or each backfill call would wait for a whole sweep), below chart requests.
              'normal',
            );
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

  setSelected(id: string | null): void {
    this.selected = id;
  }

  onSelectedOi(listener: SelectedListener): void {
    this.listeners.push(listener);
  }

  async pollSelected(): Promise<void> {
    const id = this.selected;
    if (!id || this.polling) return;
    const { rest, limiter, store, history } = this.deps;
    this.polling = true;
    try {
      const body = await limiter.run(() => rest.get<any>('/fapi/v1/openInterest', { symbol: toBinanceSymbol(id) }), 'high');
      const oi = Number(body?.openInterest);
      if (!Number.isFinite(oi) || this.selected !== id) return;
      const now = this.now();
      store.applyOi(id, oi);
      history.add(id, now, oi);
      store.applyOiChg(id, history.changePct(id, now));
      for (const listener of this.listeners) listener(id, now, oi);
    } catch {
      // Keep the last value; the next poll tries again.
    } finally {
      this.polling = false;
    }
  }

  start(): void {
    void this.backfill();
    void this.sweepOnce();
    this.timers.push(setInterval(() => void this.sweepOnce(), this.deps.config.sweepIntervalMs));
    this.timers.push(setInterval(() => void this.pollSelected(), this.deps.config.selectedPollMs));
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
  }
}
