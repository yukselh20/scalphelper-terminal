import { defaultWorkspaceFile, type Candle, type FundingSample, type RatioPoint, type SymbolInfo, type TimeframeId, type WatchRow } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import type { Lane } from './budget';
import { contextWithout, JournalContext, longShortReading } from './journalContext';

const HOUR = 3_600_000;
/** 12:30: inside a 4h and a 1d candle. */
const AT = Date.UTC(2026, 10, 17, 12, 30, 0);
const COIN = 'AUSDT_PERP';
const BTC = 'BTCUSDT_PERP';

const sym = (id: string, kind: 'crypto' | 'tradfi' = 'crypto'): SymbolInfo => ({ id, exchange: 'binance', base: id, quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 4, kind });
const row = (id: string, volUsd: number): WatchRow => ({ id, price: 100, chgPct: id === BTC ? -1.5 : 7, volUsd, fundingRate: 0.02, nextFundingTime: null, oiUsd: 1, oiChgPct: 2.5 });
/** Rising or falling candles whose last one is forming at `AT`. */
const bars = (tf: TimeframeId, up: boolean): Candle[] => {
  const ms = tf === '1d' ? 24 * HOUR : 4 * HOUR;
  const last = Math.floor(AT / ms) * ms;
  return Array.from({ length: 101 }, (_, i) => {
    const c = up ? 100 + i : 300 - i;
    return { t: (last - (100 - i) * ms) / 1000, o: c - 1, h: c + 1, l: c - 2, c, v: 1 };
  });
};
const hourly = (values: number[]): RatioPoint[] => values.map((v, i) => ({ t: AT - 30 * 60_000 - (values.length - 1 - i) * HOUR, long: v, short: 1 - v }));

function setup() {
  let timer: (() => void) | null = null;
  const lanes: Lane[] = [];
  const state = {
    now: AT,
    hangCandles: false,
    candlesFail: false,
    depthCalls: 0,
    r5: [{ t: AT - 60_000, long: 0.6, short: 0.4 }] as RatioPoint[],
    r1: hourly(Array.from({ length: 100 }, (_, i) => 0.5 + i / 500)),
    extra: [] as Candle[],
    btcUp: true,
    samples: [] as FundingSample[],
  };
  const file = defaultWorkspaceFile(() => 'x');
  const timed = <T,>(data: T) => ({ data, cache: 'miss' as const, upstreamMs: 0 });
  const context = new JournalContext({
    store: { snapshot: () => [row(BTC, 9e9), row(COIN, 5e7), row('BUSDT_PERP', 6e7), row('GOLD_PERP', 8e9)] },
    symbols: { fundingHours: (id) => (id === COIN ? 4 : null), all: () => [sym(BTC), sym(COIN), sym('BUSDT_PERP'), sym('GOLD_PERP', 'tradfi')] },
    workspace: { get: () => file },
    funding: { samples: () => state.samples },
    ratios: {
      series: async (_id, kind, period, lane) => {
        lanes.push(lane);
        return timed(kind === 'longShort' && period === '1h' ? state.r1 : state.r5);
      },
    },
    candles: {
      candles: (id, tf, _limit, lane) => {
        lanes.push(lane);
        if (state.candlesFail) return Promise.reject(new Error('down'));
        if (state.hangCandles) return new Promise(() => {});
        return Promise.resolve(timed([...bars(tf, id === BTC ? state.btcUp : true), ...(id === COIN ? state.extra : [])]));
      },
    },
    oi: {
      oiHistory: async (_id, _tf, lane) => {
        lanes.push(lane);
        return timed([]);
      },
    },
    depthSnapshot: async () => {
      state.depthCalls++;
      return { lastUpdateId: 1, bids: [['99.9', '30'], ['99.5', '0.0001']], asks: [['100.1', '10'], ['100.5', '0.0001']] };
    },
    bandPct: 1,
    oiWindowMin: 15,
    now: () => state.now,
    monotonic: () => state.now,
    setTimer: (fn) => {
      timer = fn;
      return 1;
    },
    clearTimer: () => {},
  });
  return { context, state, lanes, fire: () => timer?.() };
}

describe('JournalContext', () => {
  it('takes what is in memory at the entry, with the rank among coins of the same kind', () => {
    const { context } = setup();
    context.noteDepth(COIN, { t: AT - 1000, bidPct: 50, avgBidPct: 62, bandPct: 1 });
    expect(context.moment(COIN).fast).toEqual({
      fundingPct: 0.02, fundingHours: 4, oiChgPct: 2.5, oiWindowMin: 15, chgPct: 7, volUsd: 5e7,
      volRank: { position: 3, of: 3, kind: 'crypto' }, btcChgPct: -1.5, book: { bidPct: 62, bandPct: 1, source: '60 s average' },
    });
    // Not in fundingInfo: not known, instead of a guess of 8 h.
    expect(context.moment('GOLD_PERP').fast.fundingHours).toBeNull();
    expect(context.moment('GOLD_PERP').fast.volRank).toEqual({ position: 1, of: 1, kind: 'tradfi' });
  });

  it('an order book reading older than 5 s is not used', () => {
    const { context, state } = setup();
    // Its own time stamp is the PC's and says nothing; what counts is when it came in.
    context.noteDepth(COIN, { t: AT + 9e6, bidPct: 50, avgBidPct: 62, bandPct: 1 });
    state.now += 6000;
    expect(context.moment(COIN).fast.book).toBeNull();
  });

  it('reads the rest in the alerts lane: share with percentile, divergences, BTC trend, checklist, one book snapshot', async () => {
    const { context, state, lanes } = setup();
    state.btcUp = false;
    const got = await context.capture(COIN, AT, context.moment(COIN));
    expect(got.longShort!.longPct).toBeCloseTo(60);
    // 0.500, 0.502 ... 0.600 are at or below 0.6: 51 of 100.
    expect(got.longShort!.percentile).toBeCloseTo(51);
    expect(got.btcTrend4h).toMatchObject({ lean: 'short', text: expect.stringContaining('below EMA 50') });
    expect(got.btcTrend1d.lean).toBe('short');
    expect(got.rsiDiv4h.text).toMatch(/none in the last/);
    expect(got.checklist!.rows.find((r) => r.label === 'Trend 4h')).toMatchObject({ lean: 'long' });
    expect(got.checklist!.rows.find((r) => r.label === 'Volume')!.lean).not.toBe('na');
    expect(got.book).toEqual({ bidPct: expect.closeTo(74.96, 1), bandPct: expect.any(Number), source: 'single snapshot' });
    expect(got.missing).toEqual({});
    expect(new Set(lanes)).toEqual(new Set(['alerts']));
    expect(state.depthCalls).toBe(1);
  });

  it('asks for no snapshot when the book was in memory', async () => {
    const { context, state } = setup();
    context.noteDepth(COIN, { t: AT, bidPct: 50, avgBidPct: 62, bandPct: 1 });
    await context.capture(COIN, AT, context.moment(COIN));
    expect(state.depthCalls).toBe(0);
  });

  it('drops data newer than the entry', async () => {
    const { context, state } = setup();
    // A 4h candle that opened after the entry would make the one forming at the entry look closed.
    state.extra = [{ t: AT / 1000 + 60, o: 1, h: 1, l: 1, c: 1, v: 1 }];
    state.r5 = [...state.r5, { t: AT + 60_000, long: 0.9, short: 0.1 }];
    const got = await context.capture(COIN, AT, context.moment(COIN));
    expect(got.longShort!.longPct).toBeCloseTo(60);
    expect(got.checklist!.rows.find((r) => r.label === 'Trend 4h')!.lean).toBe('long');
  });

  it('late candles, ratios and funding change nothing in the saved context', async () => {
    const read = async (late: boolean) => {
      const { context, state } = setup();
      const minutesAgo = (n: number) => ({ t: AT - n * 60_000, rate: 0.01 });
      state.samples = [minutesAgo(3), minutesAgo(2), minutesAgo(1)];
      const moment = context.moment(COIN);
      if (late) {
        // Two, so that without the cut the first of them would be a closed candle at a price of 1.
        state.extra = [1, 2].map((i) => ({ t: AT / 1000 + i * 60, o: 1, h: 1, l: 1, c: 1, v: 99 }));
        state.r5 = [...state.r5, { t: AT + 60_000, long: 0.9, short: 0.1 }];
        state.samples = [...state.samples, minutesAgo(0), minutesAgo(-1)];
      }
      return context.capture(COIN, AT, moment);
    };
    const [clean, late] = [await read(false), await read(true)];
    expect(clean.checklist!.rows.find((r) => r.label === 'Funding trend')!.text).toContain('collecting (2 min)');
    expect(late).toEqual(clean);
  });

  it('funding samples are the ones in memory at the entry, whatever clock stamped them', () => {
    const { context, state } = setup();
    state.samples = [{ t: AT + 7_200_000, rate: 0.01 }];
    const moment = context.moment(COIN);
    state.samples = [...state.samples, { t: AT + 7_260_000, rate: 0.5 }];
    expect(moment.fundingHist).toEqual([{ t: AT + 7_200_000, rate: 0.01 }]);
  });

  it('is sealed after 60 s with what there is', async () => {
    const { context, state, fire } = setup();
    state.hangCandles = true;
    const running = context.capture(COIN, AT, context.moment(COIN));
    await new Promise((r) => setTimeout(r, 0));
    state.now = AT + 60_000;
    fire();
    const got = await running;
    expect(got.rsiDiv4h).toEqual({ lean: 'na', text: 'n/a · not read within 60 s' });
    expect(got.btcTrend4h.text).toBe('n/a · not read within 60 s');
    expect(got.longShort).not.toBeNull();
    expect(got.sealedAt).toBe(AT + 60_000);
  });

  it('a part that fails says so and spoils nothing else', async () => {
    const { context, state } = setup();
    state.candlesFail = true;
    state.r1 = state.r1.slice(-10);
    const got = await context.capture(COIN, AT, context.moment(COIN));
    expect(got.rsiDiv1d.text).toBe('n/a · no data');
    expect(got.missing).toEqual({ 'long/short': 'not enough history (10 h)' });
    expect(got.fundingPct).toBe(0.02);
  });

  it('a context that was never read is sealed with the reason', () => {
    const { context } = setup();
    const got = contextWithout(context.moment(COIN).fast, 'the app was closed', AT + 5);
    expect(got).toMatchObject({ fundingPct: 0.02, longShort: null, checklist: null, sealedAt: AT + 5, rsiDiv4h: { lean: 'na', text: 'n/a · the app was closed' } });
    expect(got.missing['order book']).toBe('the app was closed');
  });

  it('longShortReading names a limit', () => {
    expect(longShortReading({ ratios: {}, reasons: { 'ratio:longShort:5m': 'waiting for Binance limit' } })).toEqual({ na: 'waiting for Binance limit' });
  });
});
