import { DEEPEN_AFTER_MS, DEEP_BARS, FIRST_LOAD_BARS, type Candle, type OiPoint, type TimeframeId } from '@scalphelper/shared';
import { ApiError, type CacheInfo, type apiTimed } from './api';
import type { ChartMsg } from './chartFeed';

export interface ShownPair {
  symbolId: string;
  tf: TimeframeId;
}

export interface PaneState {
  status: 'loading' | 'ready' | 'error';
  /** Error text, or why a load is taking long. */
  message?: string;
  /** A note about the OI pane (the price chart is unaffected). */
  oiNote?: string;
  /** What the chart currently draws. During a switch this is still the previous pair. */
  shown: ShownPair | null;
}

export interface PaneSink {
  onLoad(candles: Candle[], info: { resetView: boolean; cache: CacheInfo; symbolId: string; tf: TimeframeId }): void;
  onOiHistory(points: OiPoint[], info: { cache: CacheInfo }): void;
  onBar(bar: Candle): void;
  onOi(tMs: number, oi: number): void;
  onState(state: PaneState): void;
}

interface Deps {
  fetch: typeof apiTimed;
  feed: { subscribe(listener: (message: ChartMsg) => void): () => void };
  /** True when the last health poll showed the Binance weight budget nearly used up. */
  throttled: () => boolean;
  /** 'reference': the reference panel, which the server serves after the coin being stepped through. */
  lane?: 'active' | 'reference';
}

const RETRY_MS = 3000;
const SLOW_MS = 1500;
const STALE_RECHECK_MS = 1500;
const OI_LIMIT_MIN_WAIT_MS = 5000;
/** OI-history retries after other failures wait RETRY_MS, then twice as long each time, up to this. */
const OI_RETRY_MAX_MS = 30_000;
const OI_LIMIT_NOTE = 'OI history waiting for Binance limit';

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';

/**
 * Feeds one chart pane: loads candles and OI history for a pair, passes live messages on, deepens
 * the history after a moment, retries failures, and makes sure that once the pane has moved on to
 * another pair (or is gone) nothing from the old one reaches the chart.
 */
export function createPaneData(deps: Deps, sink: PaneSink) {
  const laneParam = deps.lane === 'reference' ? '&lane=reference' : '';
  const query = (pair: ShownPair) => `symbol=${encodeURIComponent(pair.symbolId)}&interval=${pair.tf}${laneParam}`;
  let wanted: ShownPair | null = null;
  let shown: ShownPair | null = null;
  /** Bars held for the shown pair. */
  let depth = 0;
  let exhausted = false;
  let disposed = false;
  /** Goes up on every show / reload / dispose; anything started under an older number is void. */
  let generation = 0;
  let controller: AbortController | null = null;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let status: PaneState['status'] = 'loading';
  let message: string | undefined;
  let oiNote: string | undefined;
  /** Live bars of the shown pair received while a same-pair request is in flight. */
  let recent: Map<number, Candle> | null = null;

  const emit = () => {
    const state: PaneState = { status, shown };
    if (message) state.message = message;
    if (oiNote) state.oiNote = oiNote;
    sink.onState(state);
  };
  const later = (ms: number, fn: () => void) => {
    const gen = generation;
    timers.push(
      setTimeout(() => {
        if (gen === generation && !disposed) fn();
      }, ms),
    );
  };
  const cancel = () => {
    generation++;
    controller?.abort();
    controller = null;
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    recent = null;
  };
  const samePair = (a: ShownPair | null, b: ShownPair | null) => a?.symbolId === b?.symbolId && a?.tf === b?.tf;

  /** Applies bars that arrived live after the server took its snapshot. */
  const withRecent = (candles: Candle[]): Candle[] => {
    if (!recent || recent.size === 0) return candles;
    const out = [...candles];
    for (const bar of [...recent.values()].sort((a, b) => a.t - b.t)) {
      const last = out[out.length - 1];
      if (!last || bar.t > last.t) out.push(bar);
      else if (bar.t === last.t) out[out.length - 1] = bar;
    }
    return out;
  };

  /**
   * `afterDeepen`: the read that follows a deepening; the backend then waits for older OI pages.
   * `failures`: OI-history attempts for this pair that failed in a row.
   */
  async function loadOi(pair: ShownPair, recheckStale: boolean, afterDeepen = false, failures = 0): Promise<void> {
    const gen = generation;
    const again = (stale: boolean, failed = 0) => () => void loadOi(pair, stale, afterDeepen, failed);
    try {
      const { body, cache } = await deps.fetch<OiPoint[]>(`/api/v1/oi-history?${query(pair)}${afterDeepen ? '&bg=1' : ''}`, controller?.signal);
      if (gen !== generation) return;
      if (oiNote) {
        oiNote = undefined;
        emit();
      }
      sink.onOiHistory(body, { cache });
      // A stale series was served at once; the server is refreshing it, so ask once more shortly.
      if (cache === 'stale' && recheckStale) later(STALE_RECHECK_MS, again(false));
    } catch (err) {
      if (gen !== generation || isAbort(err)) return;
      if (err instanceof ApiError && err.status === 503 && err.retryInMs !== undefined) {
        oiNote = OI_LIMIT_NOTE;
        emit();
        later(Math.max(err.retryInMs, OI_LIMIT_MIN_WAIT_MS), again(true));
        return;
      }
      // A request the backend refused as bad will not get better by asking again.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) return;
      // Anything else (Binance failed or timed out, the backend was briefly unreachable): ask again
      // quietly. Meanwhile the live poll draws OI from now on.
      later(Math.min(RETRY_MS * 2 ** failures, OI_RETRY_MAX_MS), again(recheckStale, failures + 1));
    }
  }

  async function deepen(pair: ShownPair): Promise<void> {
    const gen = generation;
    recent = new Map();
    try {
      const { body, cache } = await deps.fetch<Candle[]>(`/api/v1/candles?${query(pair)}&limit=${DEEP_BARS}&bg=1`, controller?.signal);
      if (gen !== generation) return;
      const candles = withRecent(body);
      recent = null;
      depth = DEEP_BARS;
      sink.onLoad(candles, { resetView: false, cache, symbolId: pair.symbolId, tf: pair.tf });
      void loadOi(pair, true, true);
    } catch {
      if (gen === generation) recent = null;
      // Silent: the chart keeps the bars it has.
    }
  }

  function start(pair: ShownPair, resetView: boolean): void {
    cancel();
    const gen = generation;
    controller = new AbortController();
    const signal = controller.signal;
    status = 'loading';
    message = undefined;
    if (resetView) oiNote = undefined;
    emit();
    later(SLOW_MS, () => {
      if (status === 'loading' && deps.throttled()) {
        message = 'Waiting for Binance rate limit';
        emit();
      }
    });
    const limit = resetView ? FIRST_LOAD_BARS : Math.max(depth, FIRST_LOAD_BARS);
    if (!resetView) recent = new Map();
    deps
      .fetch<Candle[]>(`/api/v1/candles?${query(pair)}&limit=${limit}`, signal)
      .then(({ body, cache }) => {
        if (gen !== generation) return;
        const candles = resetView ? body : withRecent(body);
        recent = null;
        shown = pair;
        depth = limit;
        // Fewer bars than asked for: the coin has no more history, so there is nothing to deepen.
        exhausted = body.length < limit;
        status = 'ready';
        message = undefined;
        sink.onLoad(candles, { resetView, cache, symbolId: pair.symbolId, tf: pair.tf });
        emit();
        void loadOi(pair, true);
        if (depth < DEEP_BARS && !exhausted) later(DEEPEN_AFTER_MS, () => void deepen(pair));
      })
      .catch((err: unknown) => {
        if (gen !== generation || isAbort(err)) return;
        status = 'error';
        message = err instanceof Error ? err.message : 'Unknown error';
        emit();
        later(RETRY_MS, () => start(pair, resetView));
      });
  }

  const unsubscribe = deps.feed.subscribe((msg) => {
    if (disposed || !shown || msg.symbol !== shown.symbolId) return;
    if (msg.type === 'kline') {
      if (msg.interval !== shown.tf) return;
      recent?.set(msg.bar.t, msg.bar);
      sink.onBar(msg.bar);
    } else {
      sink.onOi(msg.t, msg.oi);
    }
  });

  return {
    /** Shows a pair. The chart keeps the previous one until the new candles are there. */
    show(symbolId: string, tf: TimeframeId): void {
      const pair = { symbolId, tf };
      if (disposed || samePair(pair, wanted)) return;
      wanted = pair;
      start(pair, true);
    },
    /** Fetches the current pair again after live data may have been missed. The view stays put. */
    reload(): void {
      if (disposed || !wanted) return;
      start(wanted, !samePair(wanted, shown));
    },
    /** A manual retry after an error. */
    retry(): void {
      if (disposed || !wanted || status !== 'error') return;
      start(wanted, !samePair(wanted, shown));
    },
    dispose(): void {
      disposed = true;
      cancel();
      unsubscribe();
    },
  };
}

export type PaneData = ReturnType<typeof createPaneData>;
