import { SETUP_LONG_ID, SETUP_SHORT_ID, type AlertRule, type Candle, type RatioPoint, type SymbolInfo, type TimeframeId, type WatchRow } from '@scalphelper/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bullishCloses, fromCloses } from '../../../packages/shared/src/indicators/testSeries';
import type { RecordItem } from './alertEngine';
import { AlertStore } from './alertStore';
import type { Lane, RunOptions } from './budget';
import { OiLimitError, type Pair } from './candleCache';
import { SetupScanner, newerDivergence } from './setupScanner';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** 12:02:30 UTC. */
const NOW = Date.UTC(2026, 10, 17, 12, 2, 30);
const dayStart = (t: number) => Math.floor(t / DAY) * DAY;

// Ten flat bars, then the bullish series: an RSI and %K bullish divergence confirmed 3 bars ago.
const BULL = [...new Array<number>(10).fill(bullishCloses()[0]!), ...bullishCloses()].slice(0, 72);
const BULL_CANDLES = fromCloses(BULL);
const BEAR_CANDLES = fromCloses(BULL.map((c) => 200 - c));
/** The same shape four hours later: a different divergence (other pivot times). */
const shifted = (candles: Candle[]) => candles.map((c) => ({ ...c, t: c.t + 4 * 3600 }));

const ids = (n: number, prefix = 'C') => Array.from({ length: n }, (_, i) => `${prefix}${i}USDT_PERP`);
const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 4, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const row = (id: string, chgPct: number, patch: Partial<WatchRow> = {}): WatchRow => ({ id, price: 2, chgPct, volUsd: 100e6, fundingRate: 0.01, nextFundingTime: null, oiUsd: null, oiChgPct: null, ...patch });

const ratioPoints = (values: number[], stepMs: number, end: number): RatioPoint[] =>
  values.map((v, i) => ({ t: end - (values.length - 1 - i) * stepMs, long: v / 100, short: 1 - v / 100 }));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function setup(options: { dir?: string } = {}) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'scalphelper-setup-'));
  if (!options.dir) dirs.push(dir);
  let n = 0;
  const rules = new AlertStore({ dir, log: () => {}, newId: () => `r${++n}` });
  rules.load();
  const state = {
    rows: [] as WatchRow[],
    symbols: [] as SymbolInfo[],
    tickerAgeMs: 0,
    /** Long share in percent of each coin's newest 5m point. */
    long5m: new Map<string, number>(),
    candles: new Map<string, Candle[]>(),
    open: new Map<string, number>(),
    /** When set, ratio requests fail with OiLimitError. */
    oiLimit: false,
    /** Requests that reached "Binance": [time, budget, cost]. */
    requests: [] as [number, 'weight' | 'oiHist', number][],
    ratioCalls: [] as { id: string; period: string; lane: Lane; options?: RunOptions }[],
    candleCalls: [] as [string, TimeframeId, number, Lane][],
    dayOpenCalls: [] as string[],
    pins: [] as Pair[][],
    fired: [] as { rule: AlertRule; items: RecordItem[]; group?: string }[],
  };
  const ratioValid = new Map<string, number>();
  const fetchedCandles = new Set<string>();
  const scanner = new SetupScanner({
    store: { snapshot: () => state.rows.map((r) => ({ ...r })) },
    symbols: { all: () => state.symbols },
    tickerAgeMs: () => state.tickerAgeMs,
    ratios: {
      series: async (id, kind, period, lane, opts) => {
        state.ratioCalls.push({ id, period, lane, ...(opts ? { options: opts } : {}) });
        expect(kind).toBe('longShort');
        const now = Date.now();
        const key = `${id}|${period}`;
        const end = period === '5m' ? Math.floor(now / (5 * MIN)) * 5 * MIN : Math.floor(now / HOUR) * HOUR;
        const data = period === '5m' ? ratioPoints([state.long5m.get(id) ?? 44.2], 5 * MIN, end) : ratioPoints(Array.from({ length: 168 }, (_, i) => 46 + (i % 10)), HOUR, end);
        // Like RatioService: cached until 20 s after the next boundary.
        if ((ratioValid.get(key) ?? -1) > now) return { data, cache: 'hit', upstreamMs: 0 };
        if (state.oiLimit) throw new OiLimitError(42_000);
        if (opts?.wanted && !opts.wanted()) throw new Error('Dropped: the alerts request is no longer wanted');
        state.requests.push([now, 'oiHist', 1]);
        const size = period === '5m' ? 5 * MIN : HOUR;
        const boundary = Math.floor(now / size) * size;
        ratioValid.set(key, boundary + (now - boundary < 20_000 ? 0 : size) + 20_000);
        return { data, cache: 'miss', upstreamMs: 0 };
      },
    },
    candles: {
      candles: async (id, tf, limit, lane) => {
        state.candleCalls.push([id, tf, limit, lane]);
        const key = `${id}|${tf}`;
        // Kept live by the kline stream after the first fetch.
        if (!fetchedCandles.has(key)) {
          fetchedCandles.add(key);
          state.requests.push([Date.now(), 'weight', 2]);
        }
        return { data: state.candles.get(id) ?? BULL_CANDLES, cache: 'hit', upstreamMs: 0 };
      },
      setExtraPins: (owner, pairs) => {
        expect(owner).toBe('setup');
        state.pins.push(pairs);
      },
    },
    dayOpen: async (id) => {
      state.dayOpenCalls.push(id);
      state.requests.push([Date.now(), 'weight', 1]);
      return { openTime: dayStart(Date.now()), open: state.open.get(id) ?? 1 };
    },
    rules,
    record: (rule, items, group) => {
      state.fired.push({ rule, items, ...(group ? { group } : {}) });
      return [];
    },
  });
  /** `count` crypto coins, the first the largest gainer, all green, all with a bullish divergence and the shorts in the majority. */
  const market = (coins: string[]) => {
    state.symbols = coins.map(sym);
    state.rows = coins.map((id, i) => row(id, 50 - i * 0.1));
  };
  const check = async () => {
    await scanner.check();
    await vi.advanceTimersByTimeAsync(5000);
  };
  const titles = () => state.fired.flatMap((f) => f.items.map((i) => i.title));
  return { scanner, state, rules, market, check, titles, dir };
}

describe('SetupScanner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('fires within one check once all five hold, with the five conditions', async () => {
    const { scanner, state, market, titles } = setup();
    market(ids(1));
    await scanner.check();
    expect(titles()).toEqual(['Long setup · C0USDT']);
    const { rule, items } = state.fired[0]!;
    expect(rule.id).toBe(SETUP_LONG_ID);
    expect(items[0]!.conditions!.map((c) => [c.label, c.held])).toEqual([
      ['Top gainer', true],
      ['Volume', true],
      ['Daily green', true],
      ['Shorts majority', true],
      ['Divergence 4h', true],
    ]);
    expect(items[0]!.conditions![4]!.text).toBe('RSI Bull, confirmed 3 bars ago');
    expect(state.fired[0]!.group).toBeUndefined();
  });

  it('fetches in the alerts lane, in order 5m, candles, 1h, with `wanted` tied to the short list', async () => {
    const { scanner, state, market } = setup();
    market(ids(1));
    await scanner.check();
    const order = [...state.ratioCalls.map((c) => ({ what: c.period, lane: c.lane })), ...state.candleCalls.map((c) => ({ what: c[1], lane: c[3] }))];
    expect(order.every((o) => o.lane === 'alerts')).toBe(true);
    expect(state.candleCalls[0]).toEqual(['C0USDT_PERP', '4h', 499, 'alerts']);
    expect(state.ratioCalls.map((c) => c.period)).toEqual(['5m', '1h']);
    expect(state.ratioCalls[0]!.options!.wanted!()).toBe(true);
    expect(state.pins.at(-1)).toEqual([{ symbol: 'C0USDT_PERP', interval: '4h' }]);
  });

  it('a coin passing 1–2 costs one daily open; a second check none; after 00:00 UTC it is fetched again', async () => {
    const { state, market, check } = setup();
    market(ids(1));
    await check();
    await check();
    expect(state.dayOpenCalls).toEqual(['C0USDT_PERP']);
    vi.setSystemTime(Date.UTC(2026, 10, 18, 0, 0, 1));
    await check();
    expect(state.dayOpenCalls).toEqual(['C0USDT_PERP', 'C0USDT_PERP']);
  });

  it('a red day keeps the coin off the short list and costs nothing more', async () => {
    const { scanner, state, market, check } = setup();
    market(ids(1));
    state.open.set('C0USDT_PERP', 3);
    await check();
    await check();
    expect(state.fired).toEqual([]);
    expect(state.ratioCalls).toEqual([]);
    expect(state.candleCalls).toEqual([]);
    expect(scanner.status().find((s) => s.ruleId === SETUP_LONG_ID)!.shortlist).toEqual([]);
  });

  it('20 passing coins with cap 15: 15 listed', async () => {
    const { scanner, state, rules, market, check } = setup();
    const long = rules.rules().find((r) => r.id === SETUP_LONG_ID)!;
    rules.replace(SETUP_LONG_ID, { ...long, params: { ...long.params, topN: 20 } }, { symbols: new Set(), lists: new Set() });
    market(ids(20));
    await check();
    expect(scanner.status().find((s) => s.ruleId === SETUP_LONG_ID)!.shortlist).toHaveLength(15);
    expect(state.pins.at(-1)).toHaveLength(15);
  });

  it('churn: 30 new coins within 5 minutes admit at most 15', async () => {
    const { scanner, rules, market, state, check } = setup();
    const long = rules.rules().find((r) => r.id === SETUP_LONG_ID)!;
    rules.replace(SETUP_LONG_ID, { ...long, params: { ...long.params, topN: 15 } }, { symbols: new Set(), lists: new Set() });
    const listed = new Set<string>();
    const note = () => scanner.status().find((s) => s.ruleId === SETUP_LONG_ID)!.shortlist!.forEach((c) => listed.add(c.symbol));
    market(ids(15, 'A'));
    await check();
    note();
    vi.advanceTimersByTime(2 * MIN);
    market(ids(15, 'B'));
    await check();
    note();
    expect(listed.size).toBe(15);
    expect(state.dayOpenCalls.length).toBeLessThanOrEqual(15);
    // Once the first admissions are 5 minutes old, the B coins get in.
    vi.advanceTimersByTime(3 * MIN);
    await check();
    note();
    expect(listed.size).toBe(30);
  });

  it('worst case over an hour: within 45 weight and 45 OI-history requests in every 5 minutes', async () => {
    const { rules, market, state, check } = setup();
    const long = rules.rules().find((r) => r.id === SETUP_LONG_ID)!;
    rules.replace(SETUP_LONG_ID, { ...long, params: { ...long.params, topN: 15 } }, { symbols: new Set(), lists: new Set() });
    // A new set of 15 top gainers every 5 minutes, mid-window, for an hour.
    const start = Date.now();
    for (let k = 0; Date.now() < start + HOUR; k++) {
      market(ids(15, `K${k}_`));
      const until = Math.min(start + HOUR, start + (k + 1) * 5 * MIN);
      while (Date.now() < until) await check();
    }
    expect(state.fired.length).toBeGreaterThan(10);
    const windows = new Map<number, { weight: number; oiHist: number }>();
    for (const [t, budget, cost] of state.requests) {
      const w = Math.floor((t - start) / (5 * MIN));
      const sum = windows.get(w) ?? { weight: 0, oiHist: 0 };
      sum[budget] += cost;
      windows.set(w, sum);
    }
    for (const [w, sum] of windows) {
      expect(sum.weight, `window ${w}`).toBeLessThanOrEqual(45);
      expect(sum.oiHist, `window ${w}`).toBeLessThanOrEqual(45);
    }
  }, 120_000);

  it('a coin that leaves and re-enters within 5 minutes makes no new ratio request', async () => {
    const { state, market, check } = setup();
    market(ids(1));
    await check();
    const before = state.requests.filter((r) => r[1] === 'oiHist').length;
    state.rows = [row('C0USDT_PERP', 50, { price: 0.5 })]; // red: leaves
    await check();
    state.rows = [row('C0USDT_PERP', 50)];
    await check();
    expect(state.requests.filter((r) => r[1] === 'oiHist').length).toBe(before);
  });

  it('never fires with an n/a condition', async () => {
    const { scanner, state, market, check } = setup();
    state.oiLimit = true;
    market(ids(1));
    await check();
    await check();
    expect(state.fired).toEqual([]);
    const crowd = scanner.status().find((s) => s.ruleId === SETUP_LONG_ID)!.shortlist![0]!.conditions[3]!;
    expect(crowd).toEqual({ label: 'Shorts majority', held: null, text: 'n/a · waiting for Binance limit' });
    state.oiLimit = false;
    await check();
    expect(state.fired).toHaveLength(1);
  });

  it('a TradFi top gainer is neither ranked nor short-listed by the crypto setup', async () => {
    const { scanner, state, market, check } = setup();
    market(ids(2));
    state.symbols.push({ ...sym('XAUUSDT_PERP'), kind: 'tradfi' });
    state.rows.push(row('XAUUSDT_PERP', 90));
    await check();
    const shortlist = scanner.status().find((s) => s.ruleId === SETUP_LONG_ID)!.shortlist!;
    expect(shortlist.map((s) => s.symbol)).toEqual(['C0USDT_PERP', 'C1USDT_PERP']);
    expect(shortlist[0]!.conditions[0]!.text).toMatch(/^#1 of 2 crypto/);
    expect(state.fired.flatMap((f) => f.items.map((i) => i.symbol))).not.toContain('XAUUSDT_PERP');
  });

  it('asks for the 1h series again once its next point counts as available: newest + 1 h + 5 min', async () => {
    vi.setSystemTime(Date.UTC(2026, 10, 17, 12, 30));
    const { state, market, check } = setup();
    const hourly = () => state.ratioCalls.filter((c) => c.period === '1h').length;
    market(ids(1));
    await check(); // newest hourly point 12:00
    expect(hourly()).toBe(1);
    vi.setSystemTime(Date.UTC(2026, 10, 17, 13, 4, 55));
    await check();
    expect(hourly()).toBe(1);
    vi.setSystemTime(Date.UTC(2026, 10, 17, 13, 5));
    await check();
    expect(hourly()).toBe(2);
  });

  it('no time-based re-fire: all true for 10 hours gives one entry', async () => {
    const { state, market, check } = setup();
    market(ids(1));
    for (let i = 0; i < 10; i++) {
      await check();
      vi.advanceTimersByTime(HOUR);
    }
    expect(state.fired).toHaveLength(1);
    // Its 1h series is still asked for again every hour while it stays listed.
    expect(state.ratioCalls.filter((c) => c.period === '1h')).toHaveLength(10);
  });

  it('false then true again after the cooldown fires a second time; inside the cooldown not', async () => {
    const { state, market, check } = setup();
    market(ids(1));
    await check();
    state.long5m.set('C0USDT_PERP', 55); // the shorts are no longer the majority
    vi.advanceTimersByTime(5 * MIN);
    await check();
    state.long5m.set('C0USDT_PERP', 44.2);
    vi.advanceTimersByTime(5 * MIN);
    await check();
    expect(state.fired).toHaveLength(1);
    // Past the 4 h cooldown: false, then true again.
    vi.advanceTimersByTime(4 * HOUR);
    state.long5m.set('C0USDT_PERP', 55);
    await check();
    vi.advanceTimersByTime(5 * MIN);
    state.long5m.set('C0USDT_PERP', 44.2);
    await check();
    expect(state.fired).toHaveLength(2);
  });

  it('a new divergence while all hold fires after the cooldown; inside it, it is dropped and not fired later', async () => {
    const { state, market, check } = setup();
    market(ids(1));
    await check();
    // Held data is asked for again on each check and read on the next one, 5 s later.
    state.candles.set('C0USDT_PERP', shifted(BULL_CANDLES));
    await check();
    await check();
    vi.advanceTimersByTime(5 * HOUR);
    await check();
    expect(state.fired).toHaveLength(1);
    state.candles.set('C0USDT_PERP', shifted(shifted(BULL_CANDLES)));
    await check();
    await check();
    expect(state.fired).toHaveLength(2);
  });

  it('restart: a saved expired cooldown with the same divKey arms silently; a different divKey fires', async () => {
    const first = setup();
    first.market(ids(2));
    await first.check();
    expect(first.state.fired.map((f) => f.items.length)).toEqual([2]);
    first.rules.flush();
    vi.advanceTimersByTime(5 * HOUR);
    const second = setup({ dir: first.dir });
    second.market(ids(2));
    second.state.candles.set('C1USDT_PERP', shifted(BULL_CANDLES));
    await second.check();
    expect(second.titles()).toEqual(['Long setup · C1USDT']);
  });

  it('restart after the cooldown ended and another write, setup still holding: no entry', async () => {
    const first = setup();
    first.market(ids(1));
    await first.check();
    expect(first.state.fired).toHaveLength(1);
    first.rules.flush();
    vi.advanceTimersByTime(5 * HOUR);
    first.rules.setLastSeq(1); // any write after the cooldown ended
    const second = setup({ dir: first.dir });
    second.market(ids(1));
    await second.check();
    await second.check();
    expect(second.state.fired).toEqual([]);
  });

  it('restart: a new divergence dropped inside the cooldown stays dropped', async () => {
    const first = setup();
    first.market(ids(1));
    await first.check();
    first.state.candles.set('C0USDT_PERP', shifted(BULL_CANDLES));
    await first.check();
    await first.check();
    expect(first.state.fired).toHaveLength(1);
    first.rules.flush();
    vi.advanceTimersByTime(5 * HOUR);
    const second = setup({ dir: first.dir });
    second.market(ids(1));
    second.state.candles.set('C0USDT_PERP', shifted(BULL_CANDLES));
    await second.check();
    await second.check();
    expect(second.state.fired).toEqual([]);
  });

  it('a setup rule switched off and on arms silently; a later false → true fires', async () => {
    const { state, rules, market, check } = setup();
    const ctx = { symbols: new Set<string>(), lists: new Set<string>() };
    const toggle = (enabled: boolean) => rules.replace(SETUP_LONG_ID, { ...rules.rules().find((r) => r.id === SETUP_LONG_ID)!, enabled }, ctx);
    market(ids(2));
    await check();
    expect(state.fired).toHaveLength(1);
    vi.advanceTimersByTime(5 * HOUR);
    toggle(false);
    await check();
    toggle(true);
    // C1 gets a new divergence while the rule is off: already true when switched on, so seen.
    state.candles.set('C1USDT_PERP', shifted(BULL_CANDLES));
    await check();
    await check();
    expect(state.fired).toHaveLength(1);
    state.long5m.set('C0USDT_PERP', 55);
    vi.advanceTimersByTime(5 * MIN);
    await check();
    await check();
    state.long5m.set('C0USDT_PERP', 44.2);
    vi.advanceTimersByTime(5 * MIN);
    await check();
    await check();
    expect(state.fired.map((f) => f.items.map((i) => i.symbol))).toEqual([['C0USDT_PERP', 'C1USDT_PERP'], ['C0USDT_PERP']]);
  });

  it('a setup firing is written to alerts.json at once, not after 10 s', async () => {
    const { rules, market, check, dir } = setup();
    market(ids(1));
    await check();
    const again = new AlertStore({ dir, log: () => {}, newId: () => 'x' });
    again.load();
    expect(again.cooldown(SETUP_LONG_ID, 'C0USDT_PERP')?.untilMs).toBeGreaterThan(NOW);
    expect(again.seen(SETUP_LONG_ID, 'C0USDT_PERP')).toBe(rules.seen(SETUP_LONG_ID, 'C0USDT_PERP'));
  });

  it('only a divergence confirmed later than the seen one is new (an older one showing again is not)', () => {
    expect(newerDivergence('bull:100:200', 'bull:150:260')).toBe(true);
    expect(newerDivergence('bull:150:260', 'hiddenBull:90:180')).toBe(false);
    expect(newerDivergence('bull:100:200', 'hiddenBull:120:200')).toBe(false);
    expect(newerDivergence('*', 'bull:1:2')).toBe(false);
  });

  it('groups the coins of one check into one toast', async () => {
    const { scanner, state, market } = setup();
    market(ids(4));
    await scanner.check();
    expect(state.fired).toHaveLength(1);
    expect(state.fired[0]!.items).toHaveLength(4);
    expect(state.fired[0]!.group).toBe('Long setup · 4 coins: C0USDT, C1USDT, C2USDT, …');
  });

  it('a ticker 11 s old: no fetch, no entry, a note', async () => {
    const { scanner, state, market, check } = setup();
    market(ids(1));
    state.tickerAgeMs = 11_000;
    await check();
    expect(state.dayOpenCalls).toEqual([]);
    expect(state.ratioCalls).toEqual([]);
    expect(state.fired).toEqual([]);
    expect(scanner.status().find((s) => s.ruleId === SETUP_LONG_ID)!.note).toBe('paused: Binance stream down');
  });

  it('the short rule mirrors: top loser, red day, longs majority, bearish divergence', async () => {
    const { scanner, state, rules, market } = setup();
    const ctx = { symbols: new Set<string>(), lists: new Set<string>() };
    for (const id of [SETUP_LONG_ID, SETUP_SHORT_ID]) {
      const r = rules.rules().find((x) => x.id === id)!;
      rules.replace(id, { ...r, enabled: id === SETUP_SHORT_ID }, ctx);
    }
    market(ids(3));
    state.rows = state.rows.map((r, i) => ({ ...r, chgPct: -40 + i, price: 0.5 }));
    for (const id of ids(3)) {
      state.long5m.set(id, 56);
      state.candles.set(id, BEAR_CANDLES);
    }
    await scanner.check();
    expect(state.fired[0]!.rule.id).toBe(SETUP_SHORT_ID);
    expect(state.fired[0]!.items[0]!.title).toBe('Short setup · C0USDT');
    expect(state.fired[0]!.items[0]!.conditions!.map((c) => c.label)).toEqual(['Top loser', 'Volume', 'Daily red', 'Longs majority', 'Divergence 4h']);
  });

  it('no fetch at all with both setup rules off', async () => {
    const { state, rules, market, check } = setup();
    const long = rules.rules().find((r) => r.id === SETUP_LONG_ID)!;
    rules.replace(SETUP_LONG_ID, { ...long, enabled: false }, { symbols: new Set(), lists: new Set() });
    market(ids(5));
    await check();
    await check();
    expect(state.dayOpenCalls).toEqual([]);
    expect(state.ratioCalls).toEqual([]);
    expect(state.candleCalls).toEqual([]);
    expect(state.pins.at(-1) ?? []).toEqual([]);
  });

  it('no condition text says buy or sell', async () => {
    const { scanner, market } = setup();
    market(ids(3));
    await scanner.check();
    const texts = scanner.status().flatMap((s) => (s.shortlist ?? []).flatMap((c) => c.conditions.flatMap((x) => [x.label, x.text])));
    expect(texts.length).toBeGreaterThan(10);
    for (const t of texts) expect(t).not.toMatch(/buy|sell/i);
  });
});
