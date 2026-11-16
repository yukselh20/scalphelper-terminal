import { FIRST_LOAD_BARS, needKey, timeframeMs, type Candle, type CheckData, type Need, type OiPoint, type TimeframeId } from '@scalphelper/shared';
import { ApiError, type apiTimed } from './api';

// What the checklist panel reads for the active coin beyond the watchlist: candles and OI history
// of the timeframes its rows name. Everything goes through the server's background lanes, after
// the coin switch has painted, so the checklist never slows a switch down.

export interface ChecklistFeed {
  /** The coin these candles and OI belong to. */
  symbolId: string | null;
  /** True while a newer coin is loading: the panel dims. */
  stale: boolean;
  candles: CheckData['candles'];
  oi: CheckData['oi'];
  reasons: CheckData['reasons'];
}

interface Deps {
  fetch: typeof apiTimed;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
}

/** A coin being stepped past within this time is never fetched, and the switch paints first. */
export const CHECKLIST_START_DELAY_MS = 300;
/** Bars are fetched again this long after they close, when the server has the closed bar. */
const AFTER_CLOSE_MS = 2000;
/** Wait before asking again when the refetch after a close still ends with the bar that closed. */
const SAME_BAR_RETRY_MS = 5000;
const RETRY_MS = 3000;
const RETRY_MAX_MS = 30_000;
/** Least wait after the server says the OI-history limit leaves no room. */
const LIMIT_RETRY_MIN_MS = 5000;
/** First wait before asking again for the OI point of a bar that just closed; it doubles each time. */
const OI_WAIT_MS = 10_000;
/** Asks for that point at most this many times, then the row says there is no OI for the window. */
const OI_WAIT_TRIES = 3;

// Milestone 3's ratio, fundingHist and depth needs are not fetched yet.
type FetchNeed = Extract<Need, { kind: 'candles' | 'oi' }>;

const pathOf = (symbolId: string, need: FetchNeed) =>
  need.kind === 'candles'
    ? `/api/v1/candles?symbol=${encodeURIComponent(symbolId)}&interval=${need.tf}&limit=${FIRST_LOAD_BARS}&bg=1`
    : `/api/v1/oi-history?symbol=${encodeURIComponent(symbolId)}&interval=${need.tf}&lane=preload&raw=1`;

/** Start of the next bar of `tf` after `now`, for a timeframe with no bars yet: multiples of its length (UTC). */
const nextClose = (tf: TimeframeId, now: number) => (Math.floor(now / timeframeMs(tf)) + 1) * timeframeMs(tf);

/** Close of the bar that opened at `openSec`, ms. Binance months start on the 1st (UTC), weeks on Monday. */
const closeOf = (tf: TimeframeId, openSec: number) => {
  if (tf !== '1mo') return openSec * 1000 + timeframeMs(tf);
  const open = new Date(openSec * 1000);
  return Date.UTC(open.getUTCFullYear(), open.getUTCMonth() + 1, 1);
};

export function createChecklistData(deps: Deps, onChange: (feed: ChecklistFeed) => void): { show(symbolId: string, needs: Need[]): void; dispose(): void } {
  let feed: ChecklistFeed = { symbolId: null, stale: false, candles: {}, oi: {}, reasons: {} };
  let symbolId: string | null = null;
  let needs = new Map<string, FetchNeed>();
  /** The wanted coin's data as it arrives; becomes the feed once every need has settled once. */
  let candles: CheckData['candles'] = {};
  let oi: CheckData['oi'] = {};
  let reasons: Record<string, string> = {};
  let ready = false;
  const settled = new Set<string>();
  const inFlight = new Map<string, AbortController>();
  const retries = new Map<string, unknown>();
  const failures = new Map<string, number>();
  /** OI key → the closed bar whose point is still missing, and how often it was asked for again. */
  const oiWaits = new Map<string, { t: number; tries: number }>();
  let startTimer: unknown = null;
  let refreshTimer: unknown = null;
  let disposed = false;

  const emit = () => {
    feed = { symbolId, stale: false, candles: { ...candles }, oi: { ...oi }, reasons: { ...reasons } };
    onChange(feed);
  };
  const maybeReady = () => {
    if (ready) return emit();
    if ([...needs.keys()].every((key) => settled.has(key))) {
      ready = true;
      emit();
    }
  };

  const cancel = (key: string) => {
    inFlight.get(key)?.abort();
    inFlight.delete(key);
    if (retries.has(key)) deps.clearTimer(retries.get(key));
    retries.delete(key);
    failures.delete(key);
  };

  const later = (key: string, ms: number) => {
    if (retries.has(key)) deps.clearTimer(retries.get(key));
    retries.set(
      key,
      deps.setTimer(() => {
        retries.delete(key);
        const need = needs.get(key);
        if (need) load(key, need);
      }, ms),
    );
  };

  const load = (key: string, need: FetchNeed) => {
    if (!symbolId) return;
    inFlight.get(key)?.abort();
    const controller = new AbortController();
    inFlight.set(key, controller);
    const coin = symbolId;
    const current = () => !disposed && !controller.signal.aborted && coin === symbolId && needs.get(key) === need;
    deps.fetch<Candle[] | OiPoint[]>(pathOf(coin, need), controller.signal).then(
      ({ body }) => {
        if (!current()) return;
        inFlight.delete(key);
        failures.delete(key);
        if (need.kind === 'candles') candles[need.tf] = body as Candle[];
        else oi[need.tf] = body as OiPoint[];
        delete reasons[key];
        checkOi(need.tf);
        settled.add(key);
        maybeReady();
        // The last bar decides the next close.
        if (need.kind === 'candles' && startTimer === null) scheduleRefresh();
      },
      (err: unknown) => {
        if (!current()) return;
        inFlight.delete(key);
        const failed = (failures.get(key) ?? 0) + 1;
        failures.set(key, failed);
        if (err instanceof ApiError && err.status === 503 && need.kind === 'oi') {
          reasons[key] = 'waiting for Binance limit';
          later(key, Math.max(err.retryInMs ?? LIMIT_RETRY_MIN_MS, LIMIT_RETRY_MIN_MS));
        } else {
          reasons[key] = 'no data';
          // A 404 is a coin the server does not know (delisted): asking again will not help.
          if (!(err instanceof ApiError && err.status === 404)) later(key, Math.min(RETRY_MS * 2 ** (failed - 1), RETRY_MAX_MS));
        }
        settled.add(key);
        maybeReady();
      },
    );
  };

  /**
   * The server sends OI points without carrying values forward. When the bar that just closed has
   * no point yet (Binance publishes it a little after the close), asks again on the preload lane.
   */
  const checkOi = (tf: TimeframeId) => {
    const key = needKey({ kind: 'oi', tf });
    const bars = candles[tf];
    const points = oi[tf];
    if (!needs.has(key) || !bars || !points || bars.length < 2 || inFlight.has(key) || retries.has(key)) return;
    const closed = bars[bars.length - 2]!.t;
    if (points.some((p) => p.t === closed)) {
      oiWaits.delete(key);
      return;
    }
    const wait = oiWaits.get(key);
    const tries = wait?.t === closed ? wait.tries : 0;
    if (tries >= OI_WAIT_TRIES) {
      reasons[key] = 'no OI for this window';
      return;
    }
    oiWaits.set(key, { t: closed, tries: tries + 1 });
    later(key, OI_WAIT_MS * 2 ** tries);
  };

  /** When the bar of `tf` that is forming now closes: from the last fetched bar, else from the clock. */
  const closeAt = (tf: TimeframeId) => {
    const last = candles[tf]?.at(-1);
    return last ? closeOf(tf, last.t) : nextClose(tf, deps.now());
  };

  /**
   * One timer for the earliest bar close among the needed timeframes. A need whose last request
   * failed is left to its own retry. When the close has passed but the bars do not show it yet,
   * asks again after SAME_BAR_RETRY_MS.
   */
  const scheduleRefresh = () => {
    if (refreshTimer !== null) deps.clearTimer(refreshTimer);
    refreshTimer = null;
    const due = (key: string, need: FetchNeed) => !failures.has(key) && !retries.has(key) && closeAt(need.tf) + AFTER_CLOSE_MS;
    const times = [...needs].map(([key, need]) => due(key, need)).filter((t): t is number => t !== false);
    if (times.length === 0) return;
    const wait = Math.min(...times) - deps.now();
    refreshTimer = deps.setTimer(
      () => {
        refreshTimer = null;
        const firedAt = deps.now();
        for (const [key, need] of needs) {
          const at = due(key, need);
          if (at !== false && at <= firedAt && !inFlight.has(key)) load(key, need);
        }
        scheduleRefresh();
      },
      wait > 0 ? wait : SAME_BAR_RETRY_MS,
    );
  };

  const start = () => {
    startTimer = null;
    for (const [key, need] of needs) load(key, need);
    scheduleRefresh();
  };

  const clearAll = () => {
    for (const key of new Set([...inFlight.keys(), ...retries.keys()])) cancel(key);
    if (startTimer !== null) deps.clearTimer(startTimer);
    if (refreshTimer !== null) deps.clearTimer(refreshTimer);
    startTimer = null;
    refreshTimer = null;
  };

  return {
    show(nextSymbol, nextNeeds) {
      if (disposed) return;
      const wanted = new Map<string, FetchNeed>();
      for (const need of nextNeeds) if (need.kind === 'candles' || need.kind === 'oi') wanted.set(needKey(need), need);

      if (nextSymbol !== symbolId) {
        clearAll();
        symbolId = nextSymbol;
        needs = wanted;
        candles = {};
        oi = {};
        reasons = {};
        settled.clear();
        oiWaits.clear();
        ready = false;
        // The previous coin's rows stay up, dimmed, until this coin's data is in.
        feed = { ...feed, stale: true };
        onChange(feed);
        startTimer = deps.setTimer(start, CHECKLIST_START_DELAY_MS);
        return;
      }

      const added = [...wanted.entries()].filter(([key]) => !needs.has(key));
      const removed = [...needs.keys()].filter((key) => !wanted.has(key));
      if (added.length === 0 && removed.length === 0) return;
      // An unchanged need keeps its object: a request in flight for it checks that identity.
      for (const key of wanted.keys()) if (needs.has(key)) wanted.set(key, needs.get(key)!);
      needs = wanted;
      for (const key of removed) {
        cancel(key);
        settled.delete(key);
        oiWaits.delete(key);
        delete reasons[key];
        const [kind, tf] = key.split(':') as ['candles' | 'oi', TimeframeId];
        if (![...wanted.values()].some((n) => n.kind === kind && n.tf === tf)) {
          if (kind === 'candles') delete candles[tf];
          else delete oi[tf];
        }
      }
      // Still waiting for the start delay: the new needs are fetched then.
      if (startTimer !== null) return;
      for (const [key, need] of added) load(key, need);
      scheduleRefresh();
      if (ready && removed.length > 0) emit();
    },
    dispose() {
      disposed = true;
      clearAll();
    },
  };
}
