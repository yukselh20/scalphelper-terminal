import { startWalk, type Candle, type FastContext, type FundingSample, type TradeView } from '@scalphelper/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { contextWithout } from './journalContext';
import { JournalStore } from './journalStore';
import { JournalTracker, type KlineQuery } from './journalTracker';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const COIN = 'AUSDT_PERP';
const BTC = 'BTCUSDT_PERP';
/** 10:20:37, away from a full hour. */
const T0 = Date.UTC(2026, 11, 1, 10, 20, 37);
const M0 = T0 - 37 * SEC;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FAST: FastContext = { fundingPct: 0.01, fundingHours: 8, oiChgPct: 1, oiWindowMin: 15, chgPct: 5, volUsd: 1e8, volRank: null, btcChgPct: 1, book: null };

/** A market whose prices are 100 and 50,000 except where `shape` changes a minute's candle. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-tracker-'));
  dirs.push(dir);
  let ids = 0;
  const m = {
    now: T0,
    price: 100 as number | null,
    btc: 50_000,
    age: 0,
    listed: true,
    /** exchangeInfo's delivery date once the coin is not trading any more. */
    delistedAt: null as number | null,
    /** Minutes missing from every answer. */
    hidden: new Set<number>(),
    btcEndOfData: Infinity,
    down: false,
    /** Minutes from the entry's minute → o, h, l, c. */
    shape: new Map<number, [number, number, number, number]>(),
    btcShape: new Map<number, number>(),
    /** No candle of the coin from this time on. */
    endOfData: Infinity,
    /** Binance's clock behind the PC's. */
    lag: 0,
    /** Settlements other than 0 %. */
    rates: [] as FundingSample[],
    /** The coin's interval by fundingInfo now, and the one Binance really settles by. */
    fundingHours: 8 as number | null,
    settlesEvery: 8,
    /** Settlements from this time on are not published yet. */
    ratesEnd: Infinity,
    /** Trades seen in a minute besides its candle's: [ms, price]. The candle holds them too. */
    tape: new Map<number, [number, number][]>(),
    /** aggTrades: null = older than Binance keeps, 'down', 'empty'. */
    trades: 'ok' as 'ok' | null | 'down' | 'empty',
    tradeCalls: [] as number[],
    /** Holds every klines answer back. */
    gate: null as Promise<void> | null,
    klineCalls: [] as { id: string; query: KlineQuery }[],
    fundingCalls: 0,
  };
  const candle = (id: string, openMs: number): Candle => {
    const n = Math.round((openMs - M0) / MIN);
    if (id === BTC) {
      const c = m.btcShape.get(n) ?? 50_000;
      return { t: openMs / 1000, o: c, h: c, l: c, c, v: 1 };
    }
    const [o, h, l, c] = m.shape.get(n) ?? [100, 100.1, 99.9, 100];
    const tape = (m.tape.get(n) ?? []).map(([, price]) => price);
    return { t: openMs / 1000, o, h: Math.max(h, ...tape), l: Math.min(l, ...tape), c, v: 1 };
  };
  const logs: string[] = [];
  const open = () => {
    const store = new JournalStore({ dir, log: (x) => logs.push(x), newId: () => `e${++ids}` });
    store.load();
    const tracker = new JournalTracker({
      store,
      context: {
        moment: () => ({ fast: { ...FAST, fundingHours: m.fundingHours }, row: null, symbol: null, rank: null, depth: null, fundingHist: [] }),
        capture: async (_id, at) => contextWithout(FAST, 'test', at),
      },
      price: (id) => (id === BTC ? m.btc : m.price),
      symbols: { fundingHours: () => m.fundingHours, delistedAt: (id) => (id === BTC ? null : m.delistedAt), has: (id) => id === COIN || id === 'BUSDT_PERP' ? m.listed : id === BTC },
      klines: async (id, query) => {
        m.klineCalls.push({ id, query });
        if (m.gate) await m.gate;
        if (m.down) throw new Error('Binance is not reachable');
        const upTo = Math.min(m.now - m.lag, (id === BTC ? m.btcEndOfData : m.endOfData) - 1);
        const there = (t: number) => id === BTC || !m.hidden.has(Math.round((t - M0) / MIN));
        const out: Candle[] = [];
        if (query.startTime !== undefined) for (let t = Math.ceil(query.startTime / MIN) * MIN; t <= upTo && out.length < query.limit; t += MIN) {
          if (there(t)) out.push(candle(id, t));
        }
        else for (let t = Math.floor(Math.min(query.endTime!, upTo) / MIN) * MIN; out.length < query.limit; t -= MIN) out.unshift(candle(id, t));
        return out;
      },
      // The candle's open, high, low and close at 0, 15, 30 and 59.9 s, and the tape.
      minuteTrades: async (_id, minute) => {
        const n = Math.round((minute - M0) / MIN);
        m.tradeCalls.push(n);
        if (m.trades === 'down') throw new Error('Binance is not reachable');
        if (m.trades !== 'ok') return m.trades === null ? null : [];
        const [o, h, l, c] = m.shape.get(n) ?? [100, 100.1, 99.9, 100];
        return ([[minute, o], [minute + 15 * SEC, h], [minute + 30 * SEC, l], [minute + 59_900, c], ...(m.tape.get(n) ?? [])] as [number, number][]).sort((a, b) => a[0] - b[0]).map(([t, price]) => ({ t, price }));
      },
      fundingRates: async (_id, from) => {
        m.fundingCalls++;
        const every = m.settlesEvery * HOUR;
        const out: FundingSample[] = [];
        for (let t = Math.ceil(from / every) * every; t <= m.now && t < m.ratesEnd; t += every) out.push(m.rates.find((r) => Math.abs(r.t - t) < SEC) ?? { t: t + 3, rate: 0 });
        return out;
      },
      log: (x) => logs.push(x),
      // Binance's time; none without a fresh price frame.
      now: () => (m.age > 10_000 ? null : m.now),
    });
    return { store, tracker };
  };
  return { m, open, logs };
}
type Harness = ReturnType<ReturnType<typeof setup>['open']>;

const INPUT = { id: 'trade-0001', symbol: COIN, side: 'long', mode: 'paper', stop: 98, target: null, tags: ['OI'], note: '', confidence: 2 };
const flush = () => new Promise((r) => setImmediate(r));

/** The coin's funding interval, for the entry's context too. */
const everyHours = (m: ReturnType<typeof setup>['m'], hours: number) => {
  m.fundingHours = hours;
  m.settlesEvery = hours;
};

async function logged(app: Harness, patch: object = {}): Promise<TradeView> {
  const answer = await app.tracker.log({ ...INPUT, ...patch });
  if (answer.status !== 200) throw new Error(answer.error);
  await flush();
  return answer.trade;
}
/** Runs the app second by second. */
async function seconds(m: ReturnType<typeof setup>['m'], app: Harness, n: number) {
  for (let i = 0; i < n; i++) {
    m.now += SEC;
    const n = Math.floor((m.now - M0) / MIN);
    if (m.price !== null && m.price !== 100) m.tape.set(n, [...(m.tape.get(n) ?? []), [m.now, m.price]]);
    app.tracker.tick();
  }
}
/** Runs the app minute by minute, 3 s after each. */
async function minutes(m: ReturnType<typeof setup>['m'], app: Harness, n: number) {
  for (let i = 0; i < n; i++) {
    m.now = Math.floor(m.now / MIN) * MIN + MIN + 3 * SEC;
    app.tracker.tick();
    await app.tracker.check();
  }
}

describe('logging', () => {
  it('stamps the live price and time, and locks the context when it is read', async () => {
    const { open } = setup();
    const app = open();
    const trade = await logged(app, { t: 1, entry: 1 });
    expect(trade).toMatchObject({ t: T0, entry: 100, btcEntry: 50_000, stopPct: 2, fast: FAST });
    expect(app.store.get(trade.id)!.view.context).toMatchObject({ sealedAt: T0 });
  });

  it('refuses without a fresh price, with a stop under 0.3 %, and an unknown coin', async () => {
    const { m, open } = setup();
    const app = open();
    m.age = 11_000;
    expect(await app.tracker.log(INPUT)).toMatchObject({ status: 503 });
    m.age = 0;
    m.price = null;
    expect(await app.tracker.log(INPUT)).toMatchObject({ status: 503 });
    m.price = 100;
    expect(await app.tracker.log({ ...INPUT, stop: 99.8 })).toMatchObject({ status: 400, error: expect.stringContaining('0.3 %') });
    expect(await app.tracker.log({ ...INPUT, symbol: 'NOPE' })).toMatchObject({ status: 400 });
    expect(app.store.trades()).toEqual([]);
  });

  it('without the time from Binance nothing is stamped: no log, no close, no void', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    m.age = 11_000;
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0002', symbol: 'BUSDT_PERP' })).toMatchObject({ status: 503 });
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 503 });
    expect(await app.tracker.voidTrade(trade.id, 'x')).toMatchObject({ status: 503 });
    expect(app.store.trades()).toHaveLength(1);
    expect(trade).toMatchObject({ closeAskedAt: null, void: null });
  });

  it('a repeated save is one trade', async () => {
    const { m, open } = setup();
    const app = open();
    const [a, b] = await Promise.all([app.tracker.log(INPUT), app.tracker.log(INPUT)]);
    m.price = 105;
    const c = await app.tracker.log(INPUT);
    expect([a, b, c].map((x) => x.status === 200 && x.trade.entry)).toEqual([100, 100, 100]);
    expect(app.store.trades()).toHaveLength(1);
  });

  it('the same form saved again with other values is refused, never answered as saved', async () => {
    const { open } = setup();
    const app = open();
    await logged(app);
    expect(await app.tracker.log({ ...INPUT, stop: 97 })).toMatchObject({ status: 409, error: expect.stringContaining('stop 98') });
    expect(await app.tracker.log({ ...INPUT, note: 'later' })).toMatchObject({ status: 409 });
    expect(await app.tracker.log(INPUT)).toMatchObject({ status: 200 });
    expect(app.store.trades()).toMatchObject([{ stop: 98, note: '' }]);
  });

  it('one open trade per coin within real and within paper', async () => {
    const { open } = setup();
    const app = open();
    await logged(app);
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0002', side: 'short', stop: 102 })).toMatchObject({ status: 409, error: expect.stringContaining('still open') });
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0003', mode: 'real' })).toMatchObject({ status: 200 });
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0004', symbol: 'BUSDT_PERP' })).toMatchObject({ status: 200 });
  });

  it('a first trade that hit its stop while the app was closed does not block a second', async () => {
    const { m, open } = setup();
    await logged(open());
    m.shape.set(5, [100, 100, 97, 99]);
    m.now = T0 + 10 * MIN;
    const app = open();
    // Logged at once, before the first look at the candles is done.
    app.tracker.start();
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0002' })).toMatchObject({ status: 200, trade: { t: T0 + 10 * MIN } });
    app.tracker.stop();
    expect(app.store.get('trade-0001')!.view.exit).toMatchObject({ kind: 'stop' });
  });
});

describe('exits', () => {
  it.each([
    ['stop', [[5, [100, 100.5, 97.5, 98.2]]], { kind: 'stop', price: 98 }],
    ['target', [[5, [100, 104.5, 99.5, 104]]], { kind: 'target', price: 104 }],
    ['both in one candle', [[5, [100, 104.5, 97.5, 104]]], { kind: 'stop', price: 98 }],
    ['24 h', [[1439, [100, 101, 99.9, 101]]], { kind: 'time', price: 101 }],
  ] as [string, [number, [number, number, number, number]][], object][])('%s: the same live and after a restart', async (_name, shape, exit) => {
    const run = async (closed: boolean) => {
      const { m, open } = setup();
      for (const [n, bar] of shape) m.shape.set(n, bar);
      m.btcShape.set(shape[0]![0], 50_500);
      m.rates = [{ t: Date.UTC(2026, 11, 1, 16) + 7, rate: 0.01 }];
      let app = open();
      const trade = await logged(app, { target: 104 });
      await seconds(m, app, 30);
      if (closed) {
        m.now = T0 + 25 * HOUR;
        app.tracker.tick();
        app = open();
        app.tracker.start();
        for (let i = 0; i < 20; i++) await flush();
        app.tracker.stop();
      } else await minutes(m, app, 1445);
      return app.store.get(trade.id)!.view;
    };
    const live = await run(false);
    const later = await run(true);
    expect(live.exit).toMatchObject({ ...exit, partial: false });
    expect(live.result!.btcPct).toBeCloseTo(1);
    expect(live.horizons).toMatchObject({ '1h': {}, '4h': {}, '24h': {} });
    // Closed inside the entry's minute, too.
    expect(later.exit).toEqual(live.exit);
    expect(later.result).toEqual(live.result);
    expect(later.horizons).toEqual(live.horizons);
  });

  it('a stop touched in the entry minute, after the entry', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    await seconds(m, app, 5);
    m.price = 97.9;
    await seconds(m, app, 1);
    m.price = 100;
    await seconds(m, app, 20);
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', price: 98, t: M0 + MIN - 1, partial: false });
  });

  it('prices of the entry minute from before the entry do not count', async () => {
    const { m, open } = setup();
    m.shape.set(0, [97, 105, 90, 100]);
    const app = open();
    await logged(app);
    await minutes(m, app, 3);
    expect(app.store.trades()[0]!.exit).toBeNull();
  });

  it('a candle still forming is not read as closed when the PC clock runs ahead', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    m.lag = 10 * SEC;
    // By the PC the first minute is over; Binance is still inside it and its low may yet fall.
    await minutes(m, app, 2);
    m.shape.set(1, [100, 100, 97, 99]);
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', t: M0 + 2 * MIN - 1 });
  });

  it('Binance unreachable: the trade stays open, is retried, and nothing is guessed', async () => {
    const { m, open, logs } = setup();
    const app = open();
    await logged(app);
    m.shape.set(3, [100, 100, 97, 99]);
    m.down = true;
    await minutes(m, app, 6);
    expect(app.store.trades()[0]!.exit).toBeNull();
    expect(logs.filter((l) => l.includes('not reachable'))).toHaveLength(1);
    m.down = false;
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', t: M0 + 4 * MIN - 1 });
  });

  it('a delisted coin exits at the last candle before exchangeInfo says it was delisted, also when flat candles go on', async () => {
    for (const goesOn of [true, false]) {
      const { m, open } = setup();
      const app = open();
      await logged(app);
      m.shape.set(9, [100, 100, 99, 99.2]);
      m.shape.set(10, [90, 90, 90, 90]);
      if (!goesOn) m.endOfData = M0 + 10 * MIN;
      m.now = T0 + 24 * HOUR + 6 * MIN;
      m.delistedAt = M0 + 10 * MIN;
      await app.tracker.check();
      expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'delisted', price: 99.2, t: M0 + 10 * MIN - 1 }, horizons: { '1h': { price: 99.2 }, '24h': { price: 99.2 } } });
    }
  });
});

describe('the minutes only partly inside the trade', () => {
  it('a stop touched in the entry minute is saved at once and survives a hard kill', async () => {
    const { m, open } = setup();
    let app = open();
    const trade = await logged(app);
    m.price = 97;
    await seconds(m, app, 1);
    // Nothing else ran yet: it is in the file.
    app = open();
    expect(app.store.get(trade.id)!.touch).toMatchObject({ kind: 'stop', t: T0 + SEC });
    m.price = 100;
    app.tracker.start();
    await minutes(m, app, 3);
    app.tracker.stop();
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', price: 98, t: M0 + MIN - 1, partial: false });
  });

  it('a wick nobody saw in the entry minute counts, from the trades; so does which came first', async () => {
    for (const [tape, kind] of [[[[40, 97]], 'stop'], [[[40, 105], [50, 97]], 'target'], [[[40, 97], [50, 105]], 'stop'], [[[20, 97], [30, 105]], null]] as [[number, number][], string | null][]) {
      const { m, open } = setup();
      m.tape.set(0, tape.map(([s, price]) => [M0 + s * SEC, price]));
      const app = open();
      await logged(app, { target: 104 });
      await minutes(m, app, 2);
      expect(app.store.trades()[0]!.exit?.kind ?? null).toBe(kind);
    }
  });

  it('the trades are read once and kept, also over a restart', async () => {
    const { m, open } = setup();
    let app = open();
    await logged(app);
    await minutes(m, app, 5);
    app = open();
    app.tracker.start();
    await minutes(m, app, 5);
    app.tracker.stop();
    expect(m.tradeCalls).toEqual([0]);
  });

  it('trades that cannot be read are waited for: an error, or none for a candle with volume', async () => {
    for (const state of ['down', 'empty'] as const) {
      const { m, open } = setup();
      const app = open();
      await logged(app);
      m.tape.set(0, [[M0 + 40 * SEC, 97]]);
      m.trades = state;
      await minutes(m, app, 30);
      expect(app.store.trades()[0]).toMatchObject({ exit: null, waiting: expect.any(String) });
      m.trades = 'ok';
      await minutes(m, app, 12);
      expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', partial: false });
    }
  });

  it('too old for the trades: the stop is assumed when the candle touched it, and the trade is flagged', async () => {
    const run = async (tape: [number, number][], seen?: number) => {
      const { m, open } = setup();
      let app = open();
      await logged(app, { target: 104 });
      if (seen) {
        m.price = seen;
        await seconds(m, app, 1);
      }
      m.tape.set(0, [...(m.tape.get(0) ?? []), ...tape]);
      m.trades = null;
      m.now = T0 + 50 * HOUR;
      app = open();
      app.tracker.start();
      for (let i = 0; i < 20; i++) await flush();
      app.tracker.stop();
      return app.store.trades()[0]!.exit!;
    };
    // Even though this one was before the entry: it cannot be told any more.
    expect(await run([[M0 + 10 * SEC, 97]])).toMatchObject({ kind: 'stop', price: 98, partial: true });
    // A target is never assumed in the trade's favour.
    expect(await run([[M0 + 50 * SEC, 105]])).toMatchObject({ kind: 'time', partial: true });
    // The touch that was seen and saved counts.
    expect(await run([[M0 + 10 * SEC, 97]], 105)).toMatchObject({ kind: 'target', price: 104, partial: true });
    expect(await run([])).toMatchObject({ kind: 'time', partial: false });
  });

  it('a stop touched earlier in the closing minute stands, also after a restart in it', async () => {
    const { m, open } = setup();
    let app = open();
    const trade = await logged(app);
    await minutes(m, app, 2);
    m.price = 97;
    await seconds(m, app, 1);
    m.price = 103;
    app = open();
    app.tracker.start();
    await seconds(m, app, 5);
    await app.tracker.close(trade.id);
    expect(app.store.trades()[0]!.exit).toBeNull();
    await minutes(m, app, 1);
    app.tracker.stop();
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', price: 98 });
  });

  it.each([
    ['gap past the stop, long', { side: 'long', stop: 98, target: 104 }, [95, 95.2, 94, 95], 95, { kind: 'stop', price: 95 }],
    ['gap past the stop, short', { side: 'short', stop: 102, target: 96 }, [105, 106, 104.8, 105], 105, { kind: 'stop', price: 105 }],
    ['stop inside the minute', { side: 'long', stop: 98, target: 104 }, [100, 100, 97, 97.5], 97.5, { kind: 'stop', price: 98 }],
    ['target', { side: 'long', stop: 98, target: 104 }, [100, 105, 100, 103], 103, { kind: 'target', price: 104 }],
    // Which came first is not used: without the click the candle decides, stop first.
    ['target, then stop', { side: 'long', stop: 98, target: 104 }, [100, 105, 97, 99], 99, { kind: 'stop', price: 98 }],
  ] as const)('clicking Close after a touch gives the very same exit and result as not clicking: %s', async (_name, input, bar, price, want) => {
    const run = async (click: boolean) => {
      const { m, open } = setup();
      const app = open();
      const trade = await logged(app, input);
      await minutes(m, app, 4);
      m.shape.set(5, [...bar]);
      m.btcShape.set(5, 50_500);
      await minutes(m, app, 1);
      m.now += 40 * SEC;
      m.price = price;
      if (click) await app.tracker.close(trade.id);
      await minutes(m, app, 2);
      return app.store.trades()[0]!;
    };
    const [clicked, left] = [await run(true), await run(false)];
    expect(clicked.exit).toMatchObject({ ...want, t: M0 + 6 * MIN - 1 });
    expect(clicked.exit).toEqual(left.exit);
    expect(clicked.result).toEqual(left.result);
  });

  it('a touch after the close by hand changes nothing', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 2);
    m.price = 101;
    await seconds(m, app, 5);
    const asked = m.now;
    await app.tracker.close(trade.id);
    m.price = 97;
    await seconds(m, app, 5);
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'manual', price: 101, t: asked, bestPct: expect.closeTo(1), partial: false });
  });
});

describe('missing candles never end anything', () => {
  it('a delisting still to come changes nothing: the running candle waits, and so does an old date', async () => {
    for (const at of [T0 + 10 * HOUR, T0 - HOUR]) {
      const { m, open } = setup();
      const app = open();
      await logged(app);
      m.delistedAt = at;
      await minutes(m, app, 5);
      m.now += 20 * SEC;
      await app.tracker.check();
      expect(app.store.trades()[0]).toMatchObject({ exit: null, waiting: null });
      // The candle that was running a moment ago goes on to the stop.
      m.shape.set(5, [100, 100, 97, 98]);
      await minutes(m, app, 2);
      expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop' });
    }
  });

  it('delisted in the minute after the entry: it ends at the close of the entry minute', async () => {
    const { m, open } = setup();
    m.shape.set(0, [100, 100.1, 99.4, 99.5]);
    const app = open();
    await logged(app);
    m.delistedAt = M0 + MIN;
    m.endOfData = M0 + MIN;
    await minutes(m, app, 2);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'delisted', price: 99.5, t: M0 + MIN - 1 });
  });

  it('the 1h return takes the close of its very own candle, and only once a later one is there', async () => {
    for (const lack of ['next', 'own'] as const) {
      const { m, open } = setup();
      const app = open();
      await logged(app);
      // 11:20:37 is in minute 60, so the last candle that ended by then is minute 59.
      m.shape.set(59, [100, 101, 100, 101]);
      if (lack === 'next') m.endOfData = M0 + 60 * MIN;
      else m.hidden.add(59);
      await minutes(m, app, 75);
      expect(app.store.trades()[0]!.horizons['1h']).toBeUndefined();
      m.endOfData = Infinity;
      m.hidden.clear();
      await minutes(m, app, 12);
      expect(app.store.trades()[0]!.horizons['1h']).toMatchObject({ price: 101 });
    }
  });

  it('a candle that is only seconds late is not written to the log; one that stays away is, once', async () => {
    const { m, open, logs } = setup();
    const app = open();
    await logged(app);
    // 3 s after the minute Binance does not list the new candle yet.
    m.lag = 5 * SEC;
    await minutes(m, app, 10);
    expect(logs).toEqual([]);
    m.hidden.add(12);
    await minutes(m, app, 10);
    expect(logs).toEqual([expect.stringMatching(/is pending: waiting for 1m candles/)]);
  });

  it('once it moves on, a new gap is asked for each minute again', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    m.hidden.add(2);
    m.hidden.add(20);
    await minutes(m, app, 30);
    m.hidden.delete(2);
    while (m.klineCalls.at(-1)!.query.startTime !== M0 + 20 * MIN) await minutes(m, app, 1);
    const before = m.klineCalls.length;
    await minutes(m, app, 5);
    expect(m.klineCalls.length - before).toBe(5);
  });

  const DAY_LATER = T0 + 25 * HOUR + 1000;

  it('a listed coin whose candles stop stays pending, for days, and ends right once they are there', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    m.endOfData = M0 + 10 * MIN;
    m.shape.set(30, [100, 100, 97, 99]);
    for (const at of [DAY_LATER, DAY_LATER + 5 * 24 * HOUR]) {
      m.now = at;
      await app.tracker.check();
      expect(app.store.trades()[0]).toMatchObject({ exit: null, result: null, horizons: {}, waiting: expect.stringContaining('candles') });
    }
    m.endOfData = Infinity;
    m.now += HOUR;
    await app.tracker.check();
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop', t: M0 + 31 * MIN - 1 }, horizons: { '1h': { price: 100 } }, waiting: null });
  });

  it('only empty answers: pending, listed or already gone from the list without a date', async () => {
    for (const listed of [true, false]) {
      const { m, open } = setup();
      const app = open();
      await logged(app);
      m.endOfData = 0;
      m.listed = listed;
      m.now = DAY_LATER;
      await app.tracker.check();
      expect(app.store.trades()[0]).toMatchObject({ exit: null, result: null, horizons: {} });
    }
  });

  it('delisted with one empty answer: pending until its candles are there', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    m.delistedAt = M0 + 40 * MIN;
    m.endOfData = 0;
    m.now = T0 + 24 * HOUR + 6 * MIN;
    await app.tracker.check();
    expect(app.store.trades()[0]!.exit).toBeNull();
    m.endOfData = Infinity;
    m.now += HOUR;
    await app.tracker.check();
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'delisted', t: M0 + 40 * MIN - 1 });
  });

  it('a hole around the 24 h mark, with later candles there: waits for the hole', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    for (let i = 1425; i < 1445; i++) m.hidden.add(i);
    m.shape.set(1430, [100, 100, 97, 99]);
    m.now = DAY_LATER;
    await app.tracker.check();
    expect(app.store.trades()[0]!.exit).toBeNull();
    m.hidden.clear();
    m.now += HOUR;
    await app.tracker.check();
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', t: M0 + 1431 * MIN - 1 });
  });

  it('a hole in the middle is waited for, so the app left open ends as the app restarted', async () => {
    for (const restart of [false, true]) {
      const { m, open } = setup();
      let app = open();
      await logged(app);
      m.shape.set(5, [100, 100, 97, 99]);
      m.hidden.add(5);
      await minutes(m, app, 7);
      expect(app.store.trades()[0]!.exit).toBeNull();
      m.hidden.clear();
      if (restart) {
        app = open();
        app.tracker.start();
        for (let i = 0; i < 20; i++) await flush();
        app.tracker.stop();
      }
      await minutes(m, app, 1);
      expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', t: M0 + 6 * MIN - 1 });
    }
  });

  it('a close by hand waits for every candle before it, however long, and an earlier stop stands', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 3);
    m.endOfData = M0 + 4 * MIN;
    m.shape.set(5, [100, 100, 97, 99]);
    m.price = 103;
    m.now = M0 + 8 * MIN + 10 * SEC;
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 200, trade: { exit: null } });
    await minutes(m, app, 30);
    expect(app.store.trades()[0]).toMatchObject({ exit: null, waiting: expect.any(String) });
    m.endOfData = Infinity;
    await minutes(m, app, 12);
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop', price: 98 }, result: { r: expect.closeTo(-1.07) } });
  });

  it("BTC's candles missing: the result waits for the one of the exit minute", async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    await minutes(m, app, 40);
    m.btcEndOfData = M0 + 41 * MIN;
    m.btcShape.set(62, 52_000);
    m.shape.set(62, [100, 100, 97, 98]);
    await minutes(m, app, 32);
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop' }, result: null, waiting: expect.stringContaining('BTC') });
    m.btcEndOfData = Infinity;
    await minutes(m, app, 12);
    expect(app.store.trades()[0]!.result!.btcPct).toBeCloseTo(4);
  });

  it('the 1h return waits for its own candle', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 2);
    await app.tracker.close(trade.id);
    await minutes(m, app, 28);
    m.endOfData = M0 + 31 * MIN;
    m.shape.set(59, [100, 104, 100, 104]);
    await minutes(m, app, 45);
    expect(app.store.trades()[0]!.horizons).toEqual({});
    m.endOfData = Infinity;
    await minutes(m, app, 12);
    expect(app.store.trades()[0]!.horizons).toEqual({ '1h': { price: 104, fundingPct: 0, netPct: expect.closeTo(3.86) } });
  });

  it('is retried each minute at first and every 10 minutes after, and a click asks at once', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 2);
    m.down = true;
    m.klineCalls.length = 0;
    await minutes(m, app, 10);
    expect(m.klineCalls).toHaveLength(10);
    // Before the 1h return comes due and asks for its own candle.
    await minutes(m, app, 40);
    expect(m.klineCalls).toHaveLength(14);
    m.down = false;
    const before = m.klineCalls.length;
    await app.tracker.close(trade.id);
    expect(m.klineCalls.length).toBe(before + 1);
  });

  it('a trade whose end is only not worked out yet does not hold the place of the coin', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 2);
    m.down = true;
    m.now += MIN;
    await app.tracker.close(trade.id);
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0002' })).toMatchObject({ status: 200 });
    m.now = T0 + 26 * HOUR;
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0003' })).toMatchObject({ status: 200 });
  });
});

describe('funding', () => {
  const H = (hour: number) => Date.UTC(2026, 11, 1, hour);
  /** The minute that opens at a full hour, counted from the entry's. */
  const at = (hour: number) => Math.round((H(hour) - M0) / MIN);

  it.each([['long', 98, -2.64], ['short', 102, -1.64]] as const)('a settlement published late is waited for, with its sign: %s', async (side, stop, net) => {
    const { m, open } = setup();
    const app = open();
    await logged(app, { side, stop });
    m.rates = [{ t: H(16) + 5, rate: 0.5 }];
    m.ratesEnd = H(16);
    await minutes(m, app, at(16));
    m.shape.set(at(16), side === 'long' ? [100, 100, 97, 98] : [100, 103, 100, 102]);
    await minutes(m, app, 40);
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop' }, result: null, waiting: expect.stringContaining('funding') });
    m.ratesEnd = Infinity;
    await minutes(m, app, 12);
    expect(app.store.trades()[0]!.result).toMatchObject({ fundingPct: side === 'long' ? 0.5 : -0.5, netPct: expect.closeTo(net) });
  });

  it.each([['long', 98, 0.03, -0.17], ['short', 102, -0.03, -0.11]] as const)('the 4h return pays or gets it by the side: %s', async (side, stop, fundingPct, net) => {
    const { m, open } = setup();
    everyHours(m, 4);
    const app = open();
    await logged(app, { side, stop });
    m.rates = [{ t: H(12) + 5, rate: 0.03 }];
    await minutes(m, app, 242);
    const { horizons } = app.store.trades()[0]!;
    expect(horizons['1h']).toMatchObject({ fundingPct: 0 });
    expect(horizons['4h']).toEqual({ price: 100, fundingPct, netPct: expect.closeTo(net) });
  });

  it("only the coin's own settlement hours are waited for: 4 h", async () => {
    const { m, open } = setup();
    everyHours(m, 4);
    const app = open();
    const trade = await logged(app);
    // 11:00 is none of its hours: no request.
    await minutes(m, app, 60);
    await app.tracker.close(trade.id);
    await minutes(m, app, 2);
    expect(app.store.trades()[0]).toMatchObject({ result: { fundingPct: 0 }, horizons: { '1h': {} } });
    expect(m.fundingCalls).toBe(0);
    // 12:00 lies in the 4 h.
    m.rates = [{ t: H(12) + 5, rate: 0.03 }];
    m.ratesEnd = H(12);
    await minutes(m, app, 200);
    expect(app.store.trades()[0]!.horizons['4h']).toBeUndefined();
    m.ratesEnd = Infinity;
    await minutes(m, app, 12);
    expect(app.store.trades()[0]!.horizons['4h']).toMatchObject({ fundingPct: 0.03 });
  });

  it('the interval changed or is not known: complete once a later settlement is there', async () => {
    for (const change of [4, null]) {
      const { m, open } = setup();
      const app = open();
      await logged(app);
      m.fundingHours = change;
      m.settlesEvery = 4;
      m.rates = [{ t: H(12) + 5, rate: 0.03 }];
      m.shape.set(at(12) + 5, [100, 100, 97, 98]);
      await minutes(m, app, at(12) + 60);
      expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop' }, result: null });
      m.now = H(16) + 3 * SEC;
      await minutes(m, app, 11);
      expect(app.store.trades()[0]!.result).toMatchObject({ fundingPct: 0.03 });
    }
  });

  it('a delisted coin settles no more after it: the interval of the entry counts', async () => {
    const { m, open } = setup();
    const app = open();
    await logged(app);
    m.fundingHours = null;
    m.delistedAt = H(17);
    m.rates = [{ t: H(16) + 5, rate: 0.03 }];
    m.ratesEnd = H(17);
    m.now = T0 + 25 * HOUR;
    await app.tracker.check();
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'delisted' }, result: { fundingPct: 0.03 }, horizons: { '4h': { fundingPct: 0 }, '24h': { fundingPct: 0.03 } } });
  });
});

describe('closing by hand', () => {
  it('at the live price, with BTC over the same window signed by the side', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app, { side: 'short', stop: 102 });
    await seconds(m, app, 25);
    await minutes(m, app, 5);
    m.price = 99;
    m.btc = 50_500;
    const asked = m.now;
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 200, trade: { exit: null, closeAskedAt: asked } });
    // Neither a later price nor a second click moves it.
    m.price = 90;
    m.btc = 40_000;
    m.now += SEC;
    await app.tracker.close(trade.id);
    await minutes(m, app, 1);
    expect(app.store.get(trade.id)!.view).toMatchObject({ exit: { kind: 'manual', price: 99, t: asked }, result: { fundingPct: 0 } });
    const { result } = app.store.get(trade.id)!.view;
    expect(result!.netPct).toBeCloseTo(0.86);
    expect(result!.r).toBeCloseTo(0.43);
    expect(result!.btcPct).toBeCloseTo(-1);
    expect(m.fundingCalls).toBe(0);
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 409 });
  });

  it('in the minute of the entry: a stop price from before the entry is none of the trade', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    m.tape.set(0, [[M0 + 20 * SEC, 97]]);
    await seconds(m, app, 10);
    await app.tracker.close(trade.id);
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'manual', price: 100, worstPct: 0 });
  });

  it('too old for the trades of its minute: a touched stop is assumed and the trade flagged', async () => {
    const { m, open } = setup();
    let app = open();
    const trade = await logged(app);
    await minutes(m, app, 3);
    m.down = true;
    m.now += 20 * SEC;
    await app.tracker.close(trade.id);
    m.shape.set(3, [100, 100, 97, 100]);
    m.down = false;
    m.trades = null;
    m.now = T0 + 60 * HOUR;
    app = open();
    app.tracker.start();
    for (let i = 0; i < 20; i++) await flush();
    app.tracker.stop();
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop', price: 98, partial: true }, result: { fundingPct: 0 } });
  });

  it('in the minute of the entry', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    m.price = 101;
    await seconds(m, app, 10);
    await app.tracker.close(trade.id);
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'manual', price: 101, partial: false });
  });

  it("a stop found while closing takes BTC's close of its own minute, not of the one before", async () => {
    const { m, open } = setup();
    m.btcShape.set(-1, 48_000);
    const app = open();
    const trade = await logged(app);
    m.price = 97;
    await seconds(m, app, 1);
    await app.tracker.close(trade.id);
    await minutes(m, app, 2);
    expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop', t: M0 + MIN - 1 }, result: { btcPct: 0 } });
  });

  it('does not beat a stop touched before, in a candle or in the running minute', async () => {
    const a = setup();
    const app = a.open();
    const trade = await logged(app);
    a.m.shape.set(2, [100, 100, 97.5, 99]);
    a.m.now = M0 + 3 * MIN + 20 * SEC;
    a.m.price = 103;
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 200, trade: { exit: { kind: 'stop', price: 98 } } });

    const b = setup();
    const app2 = b.open();
    const second = await logged(app2);
    await minutes(b.m, app2, 2);
    b.m.price = 97;
    await seconds(b.m, app2, 1);
    b.m.price = 103;
    await seconds(b.m, app2, 1);
    await app2.tracker.close(second.id);
    await minutes(b.m, app2, 1);
    expect(app2.store.trades()[0]!.exit).toMatchObject({ kind: 'stop', price: 98 });
  });

  it('asked while Binance is unreachable, it keeps its price and is worked out later, also after a restart', async () => {
    const { m, open } = setup();
    let app = open();
    const trade = await logged(app);
    await minutes(m, app, 3);
    m.down = true;
    m.now += 2 * MIN;
    m.price = 101;
    const asked = m.now;
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 200, trade: { exit: null, closeAskedAt: asked } });
    m.down = false;
    m.now = T0 + 30 * HOUR;
    app = open();
    app.tracker.start();
    for (let i = 0; i < 20; i++) await flush();
    app.tracker.stop();
    expect(app.store.get(trade.id)!.view.exit).toMatchObject({ kind: 'manual', price: 101, t: asked });
  });

  it('the 1h / 4h / 24h returns fill in after an early exit', async () => {
    const { m, open } = setup();
    everyHours(m, 1);
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 2);
    await app.tracker.close(trade.id);
    m.shape.set(59, [102, 102, 102, 102]);
    m.rates = [{ t: Date.UTC(2026, 11, 1, 11) + 5, rate: 0.05 }];
    await minutes(m, app, 62);
    const { horizons } = app.store.get(trade.id)!.view;
    expect(horizons['1h']).toMatchObject({ price: 102, fundingPct: 0.05 });
    expect(horizons['1h']!.netPct).toBeCloseTo(1.81);
    expect(horizons['4h']).toBeUndefined();
  });
});

describe('void', () => {
  const restart = async (open: ReturnType<typeof setup>['open']) => {
    const app = open();
    app.tracker.start();
    for (let i = 0; i < 20; i++) await flush();
    app.tracker.stop();
    return app;
  };

  it('counts from the click, is granted once that minute is over, frees the coin and is still measured', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    expect(await app.tracker.voidTrade(trade.id, ' ')).toMatchObject({ status: 400 });
    await seconds(m, app, 60);
    const asked = m.now;
    expect(await app.tracker.voidTrade(trade.id, 'wrong coin')).toMatchObject({ status: 200, trade: { void: null, voidAskedAt: asked } });
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 409, error: expect.stringContaining('void') });
    // Void or ended before it: the place is free either way.
    expect(await app.tracker.log({ ...INPUT, id: 'trade-0002' })).toMatchObject({ status: 200 });
    await minutes(m, app, 1);
    expect(app.store.get(trade.id)!.view).toMatchObject({ void: { reason: 'wrong coin', t: asked }, exit: null });
    expect(await app.tracker.close(trade.id)).toMatchObject({ status: 409 });
    expect(await app.tracker.voidTrade(trade.id, 'again')).toMatchObject({ status: 409 });
    m.shape.set(8, [100, 100, 97, 97]);
    await minutes(m, app, 10);
    expect(app.store.get(trade.id)!.view).toMatchObject({ void: { reason: 'wrong coin' }, exit: { kind: 'stop' }, result: { r: expect.closeTo(-1.07) } });
  });

  it.each([[5 * MIN, 200], [5 * MIN + 1, 409]])('the limit is 5 minutes after the entry: %i ms', async (after, status) => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 4);
    m.now = T0 + after;
    expect(await app.tracker.voidTrade(trade.id, 'x')).toMatchObject(status === 200 ? { status } : { status, error: expect.stringContaining('5 minutes') });
    await minutes(m, app, 2);
    expect(app.store.trades()[0]!.void !== null).toBe(status === 200);
  });

  it('an ended or closing trade cannot be voided', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await minutes(m, app, 1);
    await app.tracker.close(trade.id);
    expect(await app.tracker.voidTrade(trade.id, 'x')).toMatchObject({ status: 409, error: expect.stringContaining('closed') });
    await minutes(m, app, 1);
    expect(app.store.trades()[0]!.exit).toMatchObject({ kind: 'manual' });
    expect(await app.tracker.voidTrade(trade.id, 'x')).toMatchObject({ status: 409, error: expect.stringContaining('manual') });
    expect(app.store.trades()[0]).toMatchObject({ void: null, voidAskedAt: null });
  });

  it('refused at once when the touch was seen', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    m.price = 97;
    await seconds(m, app, 1);
    m.price = 100;
    await seconds(m, app, 1);
    expect(await app.tracker.voidTrade(trade.id, 'x')).toMatchObject({ status: 409, error: expect.stringContaining('stop was already touched') });
    expect(app.store.trades()[0]!.voidAskedAt).toBeNull();
  });

  it.each([
    ['in a candle not read yet', 1, 15, 'stop'],
    ['by a wick seconds before the click, in the same minute', 2, 15, 'stop'],
    ['in the entry minute', 0, 40, 'stop'],
    ['the target, seconds before the click', 2, 15, 'target'],
  ] as const)('refused when the stop or target was touched before the click: %s', async (_name, minute, sec, kind) => {
    for (const again of [false, true]) {
      const { m, open } = setup();
      let app = open();
      const trade = await logged(app, { target: 104 });
      m.tape.set(minute, [[M0 + minute * MIN + sec * SEC, kind === 'stop' ? 97 : 105]]);
      m.now = minute === 0 ? M0 + 45 * SEC : M0 + 2 * MIN + 20 * SEC;
      // The app was restarted since: nothing in memory knows of it.
      if (again) app = await restart(open);
      const answer = await app.tracker.voidTrade(trade.id, 'x');
      // A minute that is over answers at once; the click's own minute has to end first.
      if (minute === 1) expect(answer).toMatchObject({ status: 409, error: expect.stringContaining(again ? 'already closed (stop)' : 'ended before the click (stop)') });
      else expect(answer).toMatchObject({ status: 200, trade: { void: null, exit: null } });
      await minutes(m, app, 2);
      expect(app.store.trades()[0]).toMatchObject({ void: null, exit: { kind, t: M0 + (minute + 1) * MIN - 1 } });
    }
  });

  it('a price before the entry, in the same minute, is none of the trade', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    m.tape.set(0, [[M0 + 20 * SEC, 97]]);
    m.now = M0 + 45 * SEC;
    await app.tracker.voidTrade(trade.id, 'x');
    await minutes(m, app, 1);
    expect(app.store.trades()[0]).toMatchObject({ void: { reason: 'x' }, exit: null });
  });

  it('a touch after the click does not take it back, even in the same minute', async () => {
    for (const minute of [0, 2]) {
      const { m, open } = setup();
      const app = open();
      const trade = await logged(app);
      m.now = Math.max(T0 + 3 * SEC, M0 + minute * MIN + 20 * SEC);
      const asked = m.now;
      await app.tracker.voidTrade(trade.id, 'x');
      m.tape.set(minute, [[asked + 2 * SEC, 97]]);
      await minutes(m, app, 2);
      expect(app.store.trades()[0]).toMatchObject({ void: { t: asked }, exit: { kind: 'stop' } });
    }
  });

  it('a touch while the click waits for the candles, over the turn of the minute, was after it; one before it refuses', async () => {
    for (const before of [true, false]) {
      const { m, open } = setup();
      const app = open();
      const trade = await logged(app);
      await minutes(m, app, 2);
      m.now = M0 + 3 * MIN - 5 * SEC;
      m.tape.set(2, [[m.now + (before ? -SEC : SEC), 97]]);
      let go = () => {};
      m.gate = new Promise((resolve) => (go = resolve));
      const answer = app.tracker.voidTrade(trade.id, 'x');
      await flush();
      m.now += 10 * SEC;
      m.gate = null;
      go();
      await answer;
      await minutes(m, app, 1);
      expect(app.store.trades()[0]).toMatchObject({ exit: { kind: 'stop' }, void: before ? null : { t: M0 + 3 * MIN - 5 * SEC } });
    }
  });

  it('asked while Binance is unreachable, it is decided when the data is there, long after the 5 minutes and over a restart', async () => {
    for (const touched of [true, false]) {
      const { m, open } = setup();
      let app = open();
      const trade = await logged(app);
      m.down = true;
      if (touched) m.shape.set(1, [100, 100, 97, 99]);
      m.now = M0 + 3 * MIN + 10 * SEC;
      expect(await app.tracker.voidTrade(trade.id, 'x')).toMatchObject({ status: 200, trade: { void: null, voidAskedAt: m.now } });
      await minutes(m, app, 30);
      expect(app.store.trades()[0]).toMatchObject({ void: null, exit: null, waiting: expect.any(String) });
      m.down = false;
      app = await restart(open);
      expect(app.store.trades()[0]).toMatchObject(touched ? { void: null, exit: { kind: 'stop' } } : { void: { t: M0 + 3 * MIN + 10 * SEC }, exit: null });
    }
  });

  it("too old for the trades of the click's minute: granted only when its candle touched neither level", async () => {
    for (const [minute, price, granted] of [[0, 97, false], [2, 97, false], [2, 105, false], [0, 105, false], [0, 101, true], [2, 101, true]] as const) {
      const { m, open } = setup();
      let app = open();
      const trade = await logged(app, { target: 104 });
      m.down = true;
      m.now = Math.max(T0 + 3 * SEC, M0 + minute * MIN + 20 * SEC);
      await app.tracker.voidTrade(trade.id, 'x');
      m.tape.set(minute, [[m.now + 30 * SEC, price]]);
      m.down = false;
      m.trades = null;
      m.now = T0 + 60 * HOUR;
      app = await restart(open);
      const [after] = app.store.trades();
      expect([minute, price, after!.void !== null]).toEqual([minute, price, granted]);
      expect(after!.exit).not.toBeNull();
    }
  });

  it('two clicks at once save one void', async () => {
    const { m, open } = setup();
    const app = open();
    const trade = await logged(app);
    await seconds(m, app, 5);
    const saved: string[] = [];
    const append = app.store.append.bind(app.store);
    app.store.append = (event) => {
      saved.push(event.type);
      append(event);
    };
    const answers = await Promise.all([app.tracker.voidTrade(trade.id, 'a'), app.tracker.voidTrade(trade.id, 'b')]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    await minutes(m, app, 2);
    expect(saved.filter((type) => type.startsWith('void'))).toEqual(['voidAsk', 'void']);
    expect(app.store.trades()[0]!.void).toMatchObject({ reason: 'a' });
  });
});

describe('moving the stop', () => {
  const LONG = { side: 'long', stop: 98 };
  const SHORT = { side: 'short', stop: 102 };
  type Bar = [number, number, number, number];
  const moved = async (app: Harness, id: string, stop: unknown) => {
    const answer = await app.tracker.moveStop(id, stop);
    if (answer.status !== 200) throw new Error(answer.error);
    return answer.trade;
  };
  /** To 20 s into minute `n`, second by second work left out. */
  const goTo = async (m: ReturnType<typeof setup>['m'], app: Harness, n: number) => {
    while (m.now < M0 + (n - 1) * MIN + 3 * SEC) await minutes(m, app, 1);
    m.now = M0 + n * MIN + 20 * SEC;
  };

  it("saves Binance's time, the old and the new stop; the original stop and R's distance stay", async () => {
    const { m, open } = setup();
    let app = open();
    const { id } = await logged(app);
    await goTo(m, app, 3);
    m.price = 103;
    expect(await moved(app, id, 99)).toMatchObject({ stop: 98, stopPct: 2, stopMoves: [{ t: m.now, from: 98, to: 99 }] });
    m.now += SEC;
    await moved(app, id, 101.5);
    const want = { stop: 98, stopPct: 2, stopMoves: [{ t: m.now - SEC, from: 98, to: 99 }, { t: m.now, from: 99, to: 101.5 }] };
    expect(app.store.get(id)!.view).toMatchObject(want);
    app = open();
    expect(app.store.get(id)!.view).toMatchObject(want);
  });

  it.each([
    ['long', LONG, 101, [97, 98, 101, 102, 0, -1, Number.NaN, '99', null, undefined]],
    ['short', SHORT, 99, [103, 102, 99, 98, 0, -1, Infinity, '101', null, undefined]],
  ] as const)('refused and not saved: wider, the same, at or beyond the price, or no price: %s', async (_name, input, price, stops) => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app, input);
    await goTo(m, app, 2);
    m.price = price;
    for (const stop of stops) expect([stop, (await app.tracker.moveStop(id, stop)).status]).toEqual([stop, 400]);
    expect(app.store.get(id)!.view.stopMoves).toEqual([]);
  });

  it("refused without a fresh price or Binance's time, for an unknown trade, and past the 24 h", async () => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app);
    m.age = 11_000;
    expect(await app.tracker.moveStop(id, 99)).toMatchObject({ status: 503 });
    m.age = 0;
    m.price = null;
    expect(await app.tracker.moveStop(id, 99)).toMatchObject({ status: 503 });
    m.price = 100;
    expect(await app.tracker.moveStop('nope', 99)).toMatchObject({ status: 404 });
    m.down = true;
    m.now = T0 + 24 * HOUR;
    expect(await app.tracker.moveStop(id, 99)).toMatchObject({ status: 409, error: expect.stringContaining('24 h') });
    expect(app.store.get(id)!.view.stopMoves).toEqual([]);
  });

  it('refused after a close, a void, a touch or an exit', async () => {
    const start = async () => {
      const s = setup();
      const app = s.open();
      const { id } = await logged(app, { target: 104 });
      await goTo(s.m, app, 2);
      return { ...s, app, id };
    };
    const refused = async ({ app, id }: Awaited<ReturnType<typeof start>>, error: string) => {
      expect(await app.tracker.moveStop(id, 99)).toMatchObject({ status: 409, error: expect.stringContaining(error) });
      expect(app.store.get(id)!.view.stopMoves).toEqual([]);
    };
    const close = await start();
    await close.app.tracker.close(close.id);
    await refused(close, 'closed by hand');
    await minutes(close.m, close.app, 1);
    await refused(close, 'already closed (manual)');
    const voided = await start();
    await voided.app.tracker.voidTrade(voided.id, 'x');
    await refused(voided, 'void');
    await minutes(voided.m, voided.app, 1);
    await refused(voided, 'void');
    for (const [price, kind] of [[97.9, 'stop'], [104.1, 'target']] as const) {
      const touched = await start();
      touched.m.price = price;
      await seconds(touched.m, touched.app, 1);
      touched.m.price = 100;
      await seconds(touched.m, touched.app, 1);
      await refused(touched, `The ${kind} was already touched`);
    }
    // The price is beyond the target at the very moment of the click.
    const now = await start();
    now.m.price = 104.1;
    await refused(now, 'The target was already touched');
  });

  it('a touch in a candle not read yet refuses the click, and the exit is as without it', async () => {
    for (const click of [true, false]) {
      const { m, open } = setup();
      let app = open();
      const { id } = await logged(app);
      m.shape.set(2, [100, 100, 97, 100]);
      m.now = M0 + 5 * MIN + 20 * SEC;
      app = open();
      app.tracker.start();
      if (click) expect(await app.tracker.moveStop(id, 99)).toMatchObject({ status: 409, error: expect.stringContaining('ended before the click (stop)') });
      for (let i = 0; i < 20; i++) await flush();
      app.tracker.stop();
      expect(app.store.get(id)!.view).toMatchObject({ exit: { kind: 'stop', price: 98, t: M0 + 3 * MIN - 1 }, result: { r: expect.closeTo(-1.07) } });
    }
  });

  /** Moves at 20 s into minute 3; the bars follow from minute 3 on. */
  const cases: [string, { side: string; stop: number; to: number; price: number; bars: Bar[]; exit: number; minute: number }][] = [
    ['long, the moved stop', { ...LONG, to: 99, price: 100, bars: [[100, 100.1, 98.5, 100], [100, 100.1, 98.9, 100]], exit: 99, minute: 4 }],
    ['short, the moved stop', { ...SHORT, to: 101, price: 100, bars: [[100, 101.5, 99.9, 100], [100, 101.1, 99.9, 100]], exit: 101, minute: 4 }],
    ['long, past the entry', { ...LONG, to: 102, price: 103, bars: [[100, 103.5, 100, 103], [103, 104, 102.5, 103], [103, 103, 101, 101]], exit: 102, minute: 5 }],
    ['short, past the entry', { ...SHORT, to: 98, price: 97, bars: [[100, 100, 96.5, 97], [97, 97.5, 96, 97], [97, 99, 97, 99]], exit: 98, minute: 5 }],
    ['long, the old stop in the minute of the move', { ...LONG, to: 99, price: 100, bars: [[100, 100.1, 97.9, 100]], exit: 98, minute: 3 }],
    ['short, the old stop in the minute of the move', { ...SHORT, to: 101, price: 100, bars: [[100, 102.1, 99.9, 100]], exit: 102, minute: 3 }],
    ['long, a gap past the moved stop', { ...LONG, to: 102, price: 103, bars: [[100, 103.5, 100, 103], [101.2, 101.5, 101, 101]], exit: 101.2, minute: 4 }],
    ['short, a gap past the moved stop', { ...SHORT, to: 98, price: 97, bars: [[100, 100, 96.5, 97], [98.4, 99, 98.2, 99]], exit: 98.4, minute: 4 }],
  ];
  it.each(cases)('the same exit with the app open, closed, and restarted in between: %s', async (_name, c) => {
    const run = async (how: 'open' | 'closed' | 'restarted') => {
      const { m, open } = setup();
      c.bars.forEach((b, i) => m.shape.set(3 + i, b));
      m.btcShape.set(c.minute, 50_500);
      let app = open();
      const { id } = await logged(app, { side: c.side, stop: c.stop });
      await goTo(m, app, 3);
      m.price = c.price;
      await moved(app, id, c.to);
      m.price = null;
      if (how === 'closed') m.now = T0 + 25 * HOUR;
      if (how !== 'open') {
        app = open();
        app.tracker.start();
        for (let i = 0; i < 20; i++) await flush();
        app.tracker.stop();
      }
      if (how !== 'closed') await minutes(m, app, 5);
      return app.store.get(id)!.view;
    };
    const live = await run('open');
    expect(live.exit).toMatchObject({ kind: 'stop', price: c.exit, t: M0 + (c.minute + 1) * MIN - 1, partial: false });
    // R by the original 2 %, not by the moved stop.
    const net = (c.side === 'long' ? c.exit - 100 : 100 - c.exit) - 0.14;
    expect(live.result).toMatchObject({ netPct: expect.closeTo(net), r: expect.closeTo(net / 2) });
    for (const how of ['closed', 'restarted'] as const) {
      const view = await run(how);
      expect([view.exit, view.result, view.stopMoves]).toEqual([live.exit, live.result, live.stopMoves]);
    }
  });

  it('two moves in one minute: the last counts from the next', async () => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app);
    await goTo(m, app, 3);
    m.price = 103;
    await moved(app, id, 99);
    await moved(app, id, 101);
    m.shape.set(3, [100, 103, 98.5, 103]);
    m.shape.set(4, [103, 103, 100.5, 101]);
    m.price = null;
    await minutes(m, app, 3);
    expect(app.store.get(id)!.view.exit).toMatchObject({ kind: 'stop', price: 101, t: M0 + 5 * MIN - 1 });
  });

  it('moved in the minute of the entry: that minute still has the original stop, also from its trades', async () => {
    for (const [low, kind] of [[98.5, null], [97.5, 'stop']] as const) {
      const { m, open } = setup();
      const app = open();
      const { id } = await logged(app);
      m.now += 3 * SEC;
      await moved(app, id, 99);
      m.tape.set(0, [[M0 + 50 * SEC, low]]);
      await minutes(m, app, 2);
      expect(app.store.get(id)!.view.exit).toEqual(kind === null ? null : expect.objectContaining({ kind, price: 98 }));
    }
  });

  it('a live touch goes by the stop in force: the moved one only from the next minute', async () => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app);
    await goTo(m, app, 3);
    await moved(app, id, 99);
    m.price = 98.5;
    await seconds(m, app, 39);
    expect(app.store.get(id)!.touch).toBeNull();
    await seconds(m, app, 1);
    expect(app.store.get(id)!.touch).toEqual({ kind: 'stop', t: M0 + 4 * MIN });
  });

  it('closing by hand after a move: the moved stop decides the minute of the close', async () => {
    for (const [low, exit] of [[98.5, { kind: 'stop', price: 99 }], [99.2, { kind: 'manual', price: 100 }]] as const) {
      const { m, open } = setup();
      const app = open();
      const { id } = await logged(app);
      await goTo(m, app, 3);
      await moved(app, id, 99);
      await minutes(m, app, 2);
      m.now = M0 + 5 * MIN + 30 * SEC;
      m.tape.set(5, [[M0 + 5 * MIN + 10 * SEC, low]]);
      await app.tracker.close(id);
      await minutes(m, app, 1);
      expect(app.store.get(id)!.view.exit).toMatchObject(exit);
    }
  });

  it('a void after a move is judged by the stop in force, and the void trade is measured by it', async () => {
    for (const [low, granted] of [[98.5, false], [99.2, true]] as const) {
      const { m, open } = setup();
      const app = open();
      const { id } = await logged(app);
      await goTo(m, app, 1);
      await moved(app, id, 99);
      await goTo(m, app, 3);
      m.tape.set(3, [[M0 + 3 * MIN + 10 * SEC, low]]);
      await app.tracker.voidTrade(id, 'x');
      m.shape.set(6, [100, 100, 98.5, 100]);
      await minutes(m, app, 6);
      expect(app.store.get(id)!.view).toMatchObject({ void: granted ? { reason: 'x' } : null, exit: { kind: 'stop', price: 99, t: M0 + (granted ? 7 : 4) * MIN - 1 } });
    }
  });

  it('two clicks at once save one move', async () => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app);
    await goTo(m, app, 2);
    const answers = await Promise.all([app.tracker.moveStop(id, 99), app.tracker.moveStop(id, 99)]);
    expect(answers.map((a) => a.status)).toEqual([200, 400]);
    expect(app.store.get(id)!.view.stopMoves).toHaveLength(1);
  });

  it('Binance unreachable: the move is saved at the click and the candles decide later', async () => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app);
    await goTo(m, app, 3);
    m.down = true;
    await moved(app, id, 99);
    m.shape.set(4, [100, 100, 98.5, 100]);
    await minutes(m, app, 4);
    expect(app.store.get(id)!.view.exit).toBeNull();
    m.down = false;
    await minutes(m, app, 1);
    expect(app.store.get(id)!.view.exit).toMatchObject({ kind: 'stop', price: 99, t: M0 + 5 * MIN - 1 });
  });

  it('a move that cannot be saved is refused', async () => {
    const { m, open } = setup();
    const app = open();
    const { id } = await logged(app);
    await goTo(m, app, 2);
    app.store.append = () => {
      throw new Error('disk full');
    };
    expect(await app.tracker.moveStop(id, 99)).toEqual({ status: 500, error: 'disk full' });
  });
});

describe('requests', () => {
  it('a small one per open trade and minute, one for the whole catch-up', async () => {
    const { m, open } = setup();
    let app = open();
    await logged(app);
    m.klineCalls.length = 0;
    await minutes(m, app, 10);
    expect(m.klineCalls.length).toBeLessThanOrEqual(10);
    expect(Math.max(...m.klineCalls.map((c) => c.query.limit))).toBeLessThanOrEqual(100);
    m.now = T0 + 23 * HOUR;
    m.klineCalls.length = 0;
    app = open();
    app.tracker.start();
    for (let i = 0; i < 20; i++) await flush();
    app.tracker.stop();
    expect(m.klineCalls.filter((c) => c.query.limit > 2)).toHaveLength(1);
    expect(startWalk(app.store.trades()[0]!).endMs).toBe(T0 + 24 * HOUR);
  });
});
