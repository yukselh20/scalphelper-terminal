import {
  FIRST_LOAD_BARS,
  needKey,
  ratioKey,
  timeframeMs,
  type Candle,
  type CheckData,
  type FundingSample,
  type Need,
  type OiPoint,
  type RatioPoint,
  type TimeframeId,
} from '@scalphelper/shared';
import { ApiError, type apiTimed } from './api';

// What the checklist panel reads for the active coin beyond the watchlist: candles and OI history
// of the timeframes its rows name, positioning ratios and funding samples. Everything goes through
// the server's background lanes, after the coin switch has painted, so the checklist never slows a
// switch down. Depth is pushed by the server and never fetched here.

export interface ChecklistFeed {
  /** The coin these candles and OI belong to. */
  symbolId: string | null;
  /** True while a newer coin is loading: the panel dims. */
  stale: boolean;
  candles: CheckData['candles'];
  oi: CheckData['oi'];
  reasons: CheckData['reasons'];
  ratios: CheckData['ratios'];
  fundingHist: FundingSample[] | null;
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
/** The 1h ratio series are asked only once a coin has stayed this long: a coin stepped past never costs them. */
export const RATIO_1H_DELAY_MS = 2000;
/** Ratio points are fetched again this long after their period ends (the server waits 20 s for Binance). */
const RATIO_AFTER_MS = 25_000;
/** Funding samples are taken at each full minute; fetched again this long after it. */
const FUNDING_AFTER_MS = 2000;
const RATIO_PERIOD_MS = { '5m': 300_000, '1h': 3_600_000 } as const;

/** Everything fetched here: all needs but the watchlist row and the pushed depth. */
type FetchNeed = Exclude<Need, { kind: 'row' } | { kind: 'depth' }>;
type BarNeed = Extract<Need, { kind: 'candles' | 'oi' }>;
const isBarNeed = (need: FetchNeed): need is BarNeed => need.kind === 'candles' || need.kind === 'oi';
const isHourly = (need: FetchNeed) => need.kind === 'ratio' && need.period === '1h';
/** First-fetch order: candles and OI, then the 5m ratios, then funding samples. */
const rank = (need: FetchNeed) => (isBarNeed(need) ? 0 : need.kind === 'ratio' ? 1 : 2);

const pathOf = (symbolId: string, need: FetchNeed) => {
  const symbol = encodeURIComponent(symbolId);
  switch (need.kind) {
    case 'candles':
      return `/api/v1/candles?symbol=${symbol}&interval=${need.tf}&limit=${FIRST_LOAD_BARS}&bg=1`;
    case 'oi':
      return `/api/v1/oi-history?symbol=${symbol}&interval=${need.tf}&lane=preload&raw=1`;
    case 'ratio':
      return `/api/v1/ratio?symbol=${symbol}&kind=${need.ratio}&period=${need.period}`;
    case 'fundingHist':
      return `/api/v1/funding-trend?symbol=${symbol}`;
  }
};

/** The first `step` mark plus `after` that comes after `at`. */
const nextMark = (at: number, step: number, after: number) => Math.floor((at - after) / step) * step + step + after;

/** Start of the next bar of `tf` after `now`, for a timeframe with no bars yet: multiples of its length (UTC). */
const nextClose = (tf: TimeframeId, now: number) => (Math.floor(now / timeframeMs(tf)) + 1) * timeframeMs(tf);

/** Close of the bar that opened at `openSec`, ms. Binance months start on the 1st (UTC), weeks on Monday. */
const closeOf = (tf: TimeframeId, openSec: number) => {
  if (tf !== '1mo') return openSec * 1000 + timeframeMs(tf);
  const open = new Date(openSec * 1000);
  return Date.UTC(open.getUTCFullYear(), open.getUTCMonth() + 1, 1);
};

export function createChecklistData(deps: Deps, onChange: (feed: ChecklistFeed) => void): { show(symbolId: string, needs: Need[]): void; dispose(): void } {
  let feed: ChecklistFeed = { symbolId: null, stale: false, candles: {}, oi: {}, reasons: {}, ratios: {}, fundingHist: null };
  let symbolId: string | null = null;
  let needs = new Map<string, FetchNeed>();
  /** The wanted coin's data as it arrives; becomes the feed once every need has settled once. */
  let candles: CheckData['candles'] = {};
  let oi: CheckData['oi'] = {};
  let ratios: CheckData['ratios'] = {};
  let fundingHist: FundingSample[] | null = null;
  let reasons: Record<string, string> = {};
  /** When each ratio or funding need was last asked for: its next refetch follows from it. */
  const askedAt = new Map<string, number>();
  /** When the coin was named; its 1h ratio series are asked RATIO_1H_DELAY_MS later. */
  let shownAt = 0;
  let hourlyOpen = false;
  let hourlyTimer: unknown = null;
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
    feed = { symbolId, stale: false, candles: { ...candles }, oi: { ...oi }, reasons: { ...reasons }, ratios: { ...ratios }, fundingHist };
    onChange(feed);
  };
  const maybeReady = () => {
    if (ready) return emit();
    // The 1h ratio series arrive later on purpose; readiness does not wait for them.
    if ([...needs].every(([key, need]) => isHourly(need) || settled.has(key))) {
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
    if (!isBarNeed(need)) askedAt.set(key, deps.now());
    deps.fetch<unknown>(pathOf(coin, need), controller.signal).then(
      ({ body }) => {
        if (!current()) return;
        inFlight.delete(key);
        failures.delete(key);
        if (need.kind === 'candles') candles[need.tf] = body as Candle[];
        else if (need.kind === 'oi') oi[need.tf] = body as OiPoint[];
        else if (need.kind === 'ratio') ratios[ratioKey(need.ratio, need.period)] = body as RatioPoint[];
        else fundingHist = body as FundingSample[];
        delete reasons[key];
        if (isBarNeed(need)) checkOi(need.tf);
        settled.add(key);
        maybeReady();
        // The last bar decides the next close; a ratio or funding need its own next mark.
        if (startTimer === null) scheduleRefresh();
      },
      (err: unknown) => {
        if (!current()) return;
        inFlight.delete(key);
        const failed = (failures.get(key) ?? 0) + 1;
        failures.set(key, failed);
        if (err instanceof ApiError && err.status === 503 && (need.kind === 'oi' || need.kind === 'ratio')) {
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

  /** When `need` is due again: bars after their close, ratios after their period, funding each minute. */
  const nextDue = (key: string, need: FetchNeed): number | false => {
    if (isBarNeed(need)) return closeAt(need.tf) + AFTER_CLOSE_MS;
    const asked = askedAt.get(key);
    if (asked === undefined) return false;
    return need.kind === 'ratio' ? nextMark(asked, RATIO_PERIOD_MS[need.period], RATIO_AFTER_MS) : nextMark(asked, 60_000, FUNDING_AFTER_MS);
  };

  /**
   * One timer for the earliest time any need is due. A need whose last request failed is left to its
   * own retry. When a bar close has passed but the bars do not show it yet, asks again after
   * SAME_BAR_RETRY_MS.
   */
  const scheduleRefresh = () => {
    if (refreshTimer !== null) deps.clearTimer(refreshTimer);
    refreshTimer = null;
    const due = (key: string, need: FetchNeed) => !failures.has(key) && !retries.has(key) && nextDue(key, need);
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
    const first = [...needs].filter(([, need]) => !isHourly(need) || hourlyOpen).sort((a, b) => rank(a[1]) - rank(b[1]));
    for (const [key, need] of first) load(key, need);
    scheduleRefresh();
  };

  /** Arms the 1h timer when a 1h need is wanted and the coin has not been shown long enough yet. */
  const armHourly = () => {
    if (hourlyOpen || hourlyTimer !== null || ![...needs.values()].some(isHourly)) return;
    hourlyTimer = deps.setTimer(openHourly, Math.max(0, shownAt + RATIO_1H_DELAY_MS - deps.now()));
  };

  const openHourly = () => {
    hourlyTimer = null;
    hourlyOpen = true;
    // The start delay is shorter; if it has not run yet, start() takes them.
    if (startTimer !== null) return;
    for (const [key, need] of needs) if (isHourly(need) && !inFlight.has(key) && !settled.has(key)) load(key, need);
    scheduleRefresh();
  };

  const clearAll = () => {
    for (const key of new Set([...inFlight.keys(), ...retries.keys()])) cancel(key);
    if (startTimer !== null) deps.clearTimer(startTimer);
    if (refreshTimer !== null) deps.clearTimer(refreshTimer);
    if (hourlyTimer !== null) deps.clearTimer(hourlyTimer);
    startTimer = null;
    refreshTimer = null;
    hourlyTimer = null;
  };

  return {
    show(nextSymbol, nextNeeds) {
      if (disposed) return;
      const wanted = new Map<string, FetchNeed>();
      for (const need of nextNeeds) if (need.kind !== 'row' && need.kind !== 'depth') wanted.set(needKey(need), need);

      if (nextSymbol !== symbolId) {
        clearAll();
        symbolId = nextSymbol;
        needs = wanted;
        candles = {};
        oi = {};
        ratios = {};
        fundingHist = null;
        reasons = {};
        settled.clear();
        oiWaits.clear();
        askedAt.clear();
        ready = false;
        hourlyOpen = false;
        shownAt = deps.now();
        armHourly();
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
        askedAt.delete(key);
        delete reasons[key];
        const [kind, a, b] = key.split(':') as [FetchNeed['kind'], string, string];
        if (kind === 'candles') delete candles[a as TimeframeId];
        else if (kind === 'oi') delete oi[a as TimeframeId];
        else if (kind === 'ratio') delete ratios[`${a}:${b}`];
        else fundingHist = null;
      }
      armHourly();
      // Still waiting for the start delay: the new needs are fetched then.
      if (startTimer !== null) return;
      for (const [key, need] of added) if (!isHourly(need) || hourlyOpen) load(key, need);
      scheduleRefresh();
      if (ready && removed.length > 0) emit();
    },
    dispose() {
      disposed = true;
      clearAll();
    },
  };
}
