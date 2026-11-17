import { defaultWorkspaceFile, type AlertEntry, type Candle, type FundingSample, type SymbolInfo, type WorkspaceFile } from '@scalphelper/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlertEngine, EdgeState } from './alertEngine';
import { AlertHistory } from './alertHistory';
import { AlertStore } from './alertStore';

const NOW = Date.UTC(2026, 10, 17, 9, 0, 0);
const MIN = 60_000;
const HOUR = 3_600_000;

const sym = (id: string, patch: Partial<SymbolInfo> = {}): SymbolInfo => ({
  id,
  exchange: 'binance',
  base: id.replace('USDT_PERP', ''),
  quote: 'USDT',
  priceDecimals: 4,
  qtyDecimals: 0,
  fundingIntervalHours: 8,
  kind: 'crypto',
  ...patch,
});
const LETTERS = 'ABCDEFGHIJKLMN'.split('');
const COINS = LETTERS.map((l) => `${l}USDT_PERP`);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-engine-'));
  dirs.push(dir);
  let n = 0;
  const logs: string[] = [];
  const store = new AlertStore({ dir, log: (m) => logs.push(m), newId: () => `r${++n}` });
  store.load();
  const history = new AlertHistory({ dir, log: (m) => logs.push(m), counter: store });
  history.load();
  const state = {
    symbols: [sym('HUMAUSDT_PERP', { priceDecimals: 5, fundingIntervalHours: 1 }), ...COINS.map((id) => sym(id)), sym('XAUUSDT_PERP', { kind: 'tradfi' })],
    prices: new Map<string, number>(),
    funding: new Map<string, { rate: number; at: number }>(),
    oi: new Map<string, number | null>(),
    oiAsked: [] as [string, number][],
    retention: [] as number[],
    samples: new Map<string, FundingSample[]>(),
    /** 1m candles per coin, and the requests for them: [coin, timeframe, limit, lane]. */
    candles: new Map<string, Candle[]>(),
    candleCalls: [] as [string, string, number, string][],
    tickerAgeMs: 0,
    connected: true,
    delivered: [] as { entries: AlertEntry[]; groupTitle?: string }[],
    file: { ...defaultWorkspaceFile(() => `w${++n}`), lists: [{ id: 'signals', name: 'Signals', symbols: [] }, { id: 'L1', name: 'Mine', symbols: ['AUSDT_PERP'] }] } as WorkspaceFile,
  };
  const engine = new AlertEngine({
    store: {
      snapshot: () => [],
      price: (id) => state.prices.get(id) ?? null,
      funding: (id) => state.funding.get(id) ?? null,
    },
    symbols: { all: () => state.symbols },
    tickerAgeMs: () => state.tickerAgeMs,
    oi: {
      changePctOver: (id, _now, windowMs) => {
        state.oiAsked.push([id, windowMs]);
        return state.oi.get(`${id}|${windowMs}`) ?? state.oi.get(id) ?? null;
      },
      setRetention: (ms) => void state.retention.push(ms),
    },
    funding: { samples: (id) => state.samples.get(id) ?? [] },
    candles: {
      candles: async (id, tf, limit, lane) => {
        state.candleCalls.push([id, tf, limit, lane]);
        return { data: (state.candles.get(id) ?? []).slice(-limit), cache: 'hit', upstreamMs: 0 };
      },
    },
    rules: store,
    history,
    workspace: { get: () => state.file },
    delivery: { connected: () => state.connected, deliver: (entries, groupTitle) => void state.delivered.push({ entries, ...(groupTitle ? { groupTitle } : {}) }) },
    log: (m) => logs.push(m),
  });
  const ctx = { symbols: new Set(state.symbols.map((s) => s.id).concat('GONEUSDT_PERP')), lists: new Set(['signals', 'L1']) };
  const create = (raw: Record<string, unknown>) => {
    const result = store.create(raw, ctx);
    if (result.status !== 200) throw new Error(result.error);
    return result.rule;
  };
  const entries = () => history.page().reverse();
  return { engine, store, history, state, create, entries, logs };
}

describe('EdgeState', () => {
  it('first reading arms, then rose / fell / same; forgetRule starts over', () => {
    const edge = new EdgeState();
    expect(edge.step('r', 'A', true)).toBe('first');
    expect(edge.step('r', 'A', true)).toBe('same');
    expect(edge.step('r', 'A', false)).toBe('fell');
    expect(edge.step('r', 'A', true)).toBe('rose');
    expect(edge.step('r', 'B', false)).toBe('first');
    edge.forgetRule('r');
    expect(edge.step('r', 'A', false)).toBe('first');
  });
});

describe('AlertEngine: price', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('a cross up fires once and switches the rule off', () => {
    const { engine, state, store, create, entries } = setup();
    const rule = create({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102 } });
    state.prices.set('HUMAUSDT_PERP', 0.0101);
    engine.checkPrice();
    expect(entries()).toEqual([]);
    state.prices.set('HUMAUSDT_PERP', 0.01023);
    engine.checkPrice();
    expect(entries().map((e) => e.title)).toEqual(['HUMAUSDT 0.01023 crossed 0.01020 ↑']);
    expect(entries()[0]).toMatchObject({ ruleId: rule.id, ruleName: 'Price', kind: 'price', symbol: 'HUMAUSDT_PERP', silent: false, delivered: true });
    expect(store.rules().find((r) => r.id === rule.id)).toMatchObject({ enabled: false, firedAt: NOW });
    expect(state.delivered).toHaveLength(1);
    state.prices.set('HUMAUSDT_PERP', 0.0101);
    engine.checkPrice();
    state.prices.set('HUMAUSDT_PERP', 0.0103);
    engine.checkPrice();
    expect(entries()).toHaveLength(1);
  });

  it('a cross down; reaching the level counts', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102, direction: 'down' } });
    state.prices.set('HUMAUSDT_PERP', 0.0103);
    engine.checkPrice();
    state.prices.set('HUMAUSDT_PERP', 0.0102);
    engine.checkPrice();
    expect(entries().map((e) => e.title)).toEqual(['HUMAUSDT 0.01020 crossed 0.01020 ↓']);
  });

  it('a coin no rule watched in between has no stale previous price', () => {
    const { engine, state, store, create, entries } = setup();
    const rule = create({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102, repeat: true } });
    state.prices.set('HUMAUSDT_PERP', 0.0101);
    engine.checkPrice();
    const off = store.replace(rule.id, { ...rule, enabled: false }, { symbols: new Set(['HUMAUSDT_PERP']), lists: new Set() });
    if (off.status !== 200) throw new Error('not replaced');
    state.prices.set('HUMAUSDT_PERP', 0.0105);
    engine.checkPrice();
    store.replace(rule.id, { ...rule, enabled: true }, { symbols: new Set(['HUMAUSDT_PERP']), lists: new Set() });
    state.prices.set('HUMAUSDT_PERP', 0.0106);
    engine.checkPrice();
    expect(entries()).toEqual([]);
  });

  it('a move away from the level is no cross', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102 } });
    state.prices.set('HUMAUSDT_PERP', 0.0102);
    engine.checkPrice();
    state.prices.set('HUMAUSDT_PERP', 0.0105);
    engine.checkPrice();
    expect(entries()).toEqual([]);
  });

  it('repeat: stays on, and a second cross within the 1h cooldown is dropped', () => {
    const { engine, state, store, create, entries } = setup();
    const rule = create({ kind: 'price', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { level: 10, repeat: true } });
    const step = (p: number) => {
      state.prices.set('AUSDT_PERP', p);
      engine.checkPrice();
    };
    step(9);
    step(11);
    step(9);
    vi.advanceTimersByTime(30 * MIN);
    step(11);
    expect(entries()).toHaveLength(1);
    expect(store.rules().find((r) => r.id === rule.id)!.enabled).toBe(true);
    vi.advanceTimersByTime(31 * MIN);
    step(9);
    step(11);
    expect(entries()).toHaveLength(2);
  });

  it('a stream gap: after 30 s without ticker frames a jump across the level is no cross', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'price', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' }, params: { level: 0.0102 } });
    state.prices.set('HUMAUSDT_PERP', 0.0101);
    engine.checkPrice();
    state.tickerAgeMs = 30_000;
    state.prices.set('HUMAUSDT_PERP', 0.0103);
    engine.checkPrice();
    state.tickerAgeMs = 0;
    engine.checkPrice();
    expect(entries()).toEqual([]);
    expect(engine.status().find((s) => s.ruleId !== 'setupLong' && s.ruleId !== 'setupShort')).toBeDefined();
  });

  it('a delisted coin gives a status note and no entry; a disabled rule never fires', () => {
    const { engine, state, create, entries } = setup();
    const gone = create({ kind: 'price', scope: { kind: 'coin', symbol: 'GONEUSDT_PERP' }, params: { level: 1 } });
    create({ kind: 'price', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { level: 10 }, enabled: false });
    state.prices.set('GONEUSDT_PERP', 0.5);
    state.prices.set('AUSDT_PERP', 9);
    engine.checkPrice();
    state.prices.set('GONEUSDT_PERP', 2);
    state.prices.set('AUSDT_PERP', 11);
    engine.checkPrice();
    expect(entries()).toEqual([]);
    expect(engine.status().find((s) => s.ruleId === gone.id)).toMatchObject({ note: 'symbol no longer listed' });
  });

  it('delivered is whether a window was connected when it fired', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'price', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { level: 10 } });
    state.connected = false;
    state.prices.set('AUSDT_PERP', 9);
    engine.checkPrice();
    state.prices.set('AUSDT_PERP', 10);
    engine.checkPrice();
    expect(entries()[0]!.delivered).toBe(false);
    expect(state.delivered).toHaveLength(1);
  });
});

describe('AlertEngine: funding level', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  const rate = (state: ReturnType<typeof setup>['state'], id: string, r: number) => state.funding.set(id, { rate: r, at: Date.now() });

  it('a market rule created while coins already meet it fires for none of them; later risers fire, grouped', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingLevel', scope: { kind: 'market', market: 'crypto' } });
    for (const id of COINS) rate(state, id, 0.01);
    for (const id of COINS.slice(0, 3)) rate(state, id, -0.06);
    engine.checkFundingLevel();
    expect(entries()).toEqual([]);

    rate(state, 'DUSDT_PERP', -0.06);
    engine.checkFundingLevel();
    expect(entries().map((e) => [e.symbol, e.title])).toEqual([['DUSDT_PERP', 'Funding −0.060 % / 8h · at or below −0.050 % / 8h']]);
    expect(state.delivered.at(-1)).toEqual({ entries: [expect.objectContaining({ symbol: 'DUSDT_PERP' })] });

    for (const id of COINS.slice(4)) rate(state, id, -0.07);
    engine.checkFundingLevel();
    expect(entries()).toHaveLength(11);
    expect(state.delivered).toHaveLength(2);
    expect(state.delivered[1]!.entries).toHaveLength(10);
    expect(state.delivered[1]!.groupTitle).toBe('Funding at or below −0.050 % / 8h · 10 coins: EUSDT, FUSDT, GUSDT, …');
  });

  it('scales to 8 h and shows the native rate first', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingLevel', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' } });
    rate(state, 'HUMAUSDT_PERP', 0);
    engine.checkFundingLevel();
    rate(state, 'HUMAUSDT_PERP', -0.104);
    engine.checkFundingLevel();
    expect(entries()[0]!.title).toBe('Funding −0.104 % / 1h (−0.832 % / 8h) · at or below −0.050 % / 8h');
  });

  it('at or above, compared at 6 decimals', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingLevel', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { comparison: 'atOrAbove', per8hPct: 0.05 } });
    rate(state, 'AUSDT_PERP', 0.01);
    engine.checkFundingLevel();
    rate(state, 'AUSDT_PERP', 0.0500000001);
    engine.checkFundingLevel();
    expect(entries()[0]!.title).toBe('Funding 0.050 % / 8h · at or above 0.050 % / 8h');
  });

  it('a stream gap shows "paused" on a funding level rule', () => {
    const { engine, state, create } = setup();
    const rule = create({ kind: 'fundingLevel', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    state.tickerAgeMs = 11_000;
    engine.checkFundingLevel();
    expect(engine.status().find((s) => s.ruleId === rule.id)).toMatchObject({ note: 'paused: Binance stream down' });
    state.tickerAgeMs = 0;
    engine.checkFundingLevel();
    expect(engine.status().find((s) => s.ruleId === rule.id)?.note).toBeUndefined();
  });

  it('a funding reading older than 10 s changes nothing', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingLevel', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    rate(state, 'AUSDT_PERP', 0.01);
    engine.checkFundingLevel();
    state.funding.set('AUSDT_PERP', { rate: -0.06, at: Date.now() - 11_000 });
    engine.checkFundingLevel();
    expect(entries()).toEqual([]);
    rate(state, 'AUSDT_PERP', -0.06);
    engine.checkFundingLevel();
    expect(entries()).toHaveLength(1);
  });
});

describe('AlertEngine: OI change', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('15 and 60 minute windows; the title gives the change', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'oiChange', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    create({ kind: 'oiChange', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { windowMin: 60, thresholdPct: 10, direction: 'fall' } });
    state.oi.set(`AUSDT_PERP|${15 * MIN}`, 2);
    state.oi.set(`AUSDT_PERP|${60 * MIN}`, -3);
    engine.checkOi();
    expect(state.oiAsked).toEqual([
      ['AUSDT_PERP', 15 * MIN],
      ['AUSDT_PERP', 60 * MIN],
    ]);
    state.oi.set(`AUSDT_PERP|${15 * MIN}`, 6.1);
    state.oi.set(`AUSDT_PERP|${60 * MIN}`, -12.04);
    engine.checkOi();
    expect(entries().map((e) => e.title)).toEqual(['OI +6.1 % / 15m', 'OI −12.0 % / 60m']);
  });

  it('a null change keeps the state; a first reading arms silently', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'oiChange', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { direction: 'either' } });
    state.oi.set('AUSDT_PERP', null);
    engine.checkOi();
    state.oi.set('AUSDT_PERP', -7);
    engine.checkOi();
    expect(entries()).toEqual([]);
    state.oi.set('AUSDT_PERP', 1);
    engine.checkOi();
    state.oi.set('AUSDT_PERP', null);
    engine.checkOi();
    state.oi.set('AUSDT_PERP', 8);
    engine.checkOi();
    expect(entries().map((e) => e.title)).toEqual(['OI +8.0 % / 15m']);
  });

  it('OI retention follows the longest window in use', () => {
    const { engine, state, create, store } = setup();
    engine.start();
    expect(state.retention.at(-1)).toBe(60 * MIN);
    const long = create({ kind: 'oiChange', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { windowMin: 60 } });
    expect(state.retention.at(-1)).toBe(70 * MIN);
    store.remove(long.id);
    expect(state.retention.at(-1)).toBe(60 * MIN);
    engine.stop();
  });

  it('a rose inside the cooldown is dropped and does not fire when the cooldown ends while still true', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'oiChange', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    const step = (v: number) => {
      state.oi.set('AUSDT_PERP', v);
      engine.checkOi();
    };
    step(0);
    step(6);
    step(0);
    vi.advanceTimersByTime(10 * MIN);
    step(6);
    vi.advanceTimersByTime(HOUR);
    step(6);
    expect(entries()).toHaveLength(1);
    step(0);
    step(6);
    expect(entries()).toHaveLength(2);
  });

  it('a deleted list gives a status note and no entry', () => {
    const { engine, state, create, entries } = setup();
    const rule = create({ kind: 'oiChange', scope: { kind: 'list', listId: 'L1' } });
    state.file = { ...state.file, lists: state.file.lists.filter((l) => l.id !== 'L1') };
    state.oi.set('AUSDT_PERP', 0);
    engine.checkOi();
    state.oi.set('AUSDT_PERP', 9);
    engine.checkOi();
    expect(entries()).toEqual([]);
    expect(engine.status().find((s) => s.ruleId === rule.id)).toMatchObject({ note: 'list removed' });
  });
});

describe('AlertEngine: funding trend', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  /** 31 one-minute samples ending now, moving by `step` % per minute (8 h coin). */
  const series = (step: number): FundingSample[] => Array.from({ length: 31 }, (_, i) => ({ t: Date.now() - (30 - i) * MIN, rate: 0.01 + step * i }));

  it('falling fires when the row turns long', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingTrend', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    state.samples.set('AUSDT_PERP', series(0));
    engine.checkFundingTrend();
    state.samples.set('AUSDT_PERP', series(-0.002));
    engine.checkFundingTrend();
    expect(entries().map((e) => e.title)).toEqual(['Funding 0.010 % → −0.050 % / 8h · falling −0.060 % / 8h over 30 min · 30 of 30 steps down']);
    state.samples.set('AUSDT_PERP', series(0.002));
    engine.checkFundingTrend();
    expect(entries()).toHaveLength(1);
  });

  it('either fires on both directions', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingTrend', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { direction: 'either' }, cooldownMs: MIN });
    const step = (s: number) => {
      state.samples.set('AUSDT_PERP', series(s));
      engine.checkFundingTrend();
      vi.advanceTimersByTime(2 * MIN);
    };
    step(0);
    step(-0.002);
    step(0);
    step(0.002);
    expect(entries().map((e) => e.title.split(' · ')[1]!.split(' ')[0])).toEqual(['falling', 'rising']);
  });

  it('shows the rate as charged at the start and end of the window: a 1h coin', () => {
    const { engine, state, create, entries } = setup();
    vi.setSystemTime(NOW + 35 * MIN); // 09:35: the window lies inside one hourly funding period
    create({ kind: 'fundingTrend', scope: { kind: 'coin', symbol: 'HUMAUSDT_PERP' } });
    const hourly = (step: number): FundingSample[] => Array.from({ length: 31 }, (_, i) => ({ t: Date.now() - (30 - i) * MIN, rate: 0.002 + step * i }));
    state.samples.set('HUMAUSDT_PERP', hourly(0));
    engine.checkFundingTrend();
    state.samples.set('HUMAUSDT_PERP', hourly(-0.0005));
    engine.checkFundingTrend();
    expect(entries()[0]!.title).toBe('Funding 0.002 % → −0.013 % / 1h · falling −0.120 % / 8h over 30 min · 30 of 30 steps down');
  });

  /** 32 one-minute bars ending with the forming one: the 15 closed before the last 15 at `before`, the last 15 at `last`. */
  const volumes = (before: number, last: number): Candle[] =>
    Array.from({ length: 32 }, (_, i) => ({ t: (Date.now() - (31 - i) * MIN) / 1000, o: 1, h: 1, l: 1, c: 1, v: i === 31 ? 0 : i >= 16 ? last : before }));

  it('"require volume rising": fires only once the last 15 closed 1m bars outweigh the 15 before', async () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingTrend', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { requireVolume: true } });
    state.candles.set('AUSDT_PERP', volumes(100, 90));
    state.samples.set('AUSDT_PERP', series(0));
    await engine.checkFundingTrend();
    expect(state.candleCalls).toEqual([]); // no trend, no request
    state.samples.set('AUSDT_PERP', series(-0.002));
    await engine.checkFundingTrend();
    expect(entries()).toEqual([]);
    expect(state.candleCalls).toEqual([['AUSDT_PERP', '1m', 32, 'alerts']]);
    state.candles.set('AUSDT_PERP', volumes(100, 120));
    await engine.checkFundingTrend();
    expect(entries().map((e) => e.title)).toEqual(['Funding 0.010 % → −0.050 % / 8h · falling −0.060 % / 8h over 30 min · 30 of 30 steps down · volume rising']);
  });

  it('volume off by default: no candle request', async () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingTrend', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    state.candles.set('AUSDT_PERP', volumes(100, 90));
    state.samples.set('AUSDT_PERP', series(0));
    await engine.checkFundingTrend();
    state.samples.set('AUSDT_PERP', series(-0.002));
    await engine.checkFundingTrend();
    expect(entries()).toHaveLength(1);
    expect(state.candleCalls).toEqual([]);
  });

  it('collecting (n/a) changes nothing', () => {
    const { engine, state, create, entries } = setup();
    create({ kind: 'fundingTrend', scope: { kind: 'coin', symbol: 'AUSDT_PERP' } });
    state.samples.set('AUSDT_PERP', series(0));
    engine.checkFundingTrend();
    state.samples.set('AUSDT_PERP', series(-0.002).slice(-5));
    engine.checkFundingTrend();
    state.samples.set('AUSDT_PERP', series(-0.002));
    engine.checkFundingTrend();
    expect(entries()).toHaveLength(1);
  });
});

describe('AlertEngine: wording', () => {
  it('no title says buy or sell', () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const { engine, state, create, entries } = setup();
    create({ kind: 'price', scope: { kind: 'coin', symbol: 'AUSDT_PERP' }, params: { level: 10 } });
    create({ kind: 'oiChange', scope: { kind: 'market', market: 'crypto' } });
    state.prices.set('AUSDT_PERP', 9);
    for (const id of COINS) state.oi.set(id, 0);
    engine.checkPrice();
    engine.checkOi();
    state.prices.set('AUSDT_PERP', 11);
    for (const id of COINS) state.oi.set(id, 9);
    engine.checkPrice();
    engine.checkOi();
    const texts = [...entries().map((e) => e.title), ...state.delivered.map((d) => d.groupTitle ?? '')];
    expect(texts.length).toBeGreaterThan(5);
    for (const t of texts) expect(t).not.toMatch(/buy|sell/i);
  });
});
