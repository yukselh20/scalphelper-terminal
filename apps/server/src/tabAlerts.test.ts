import { defaultWorkspaceFile, type AlertRule, type Candle, type ChecklistRow, type RatioPoint, type SymbolInfo, type TimeframeId, type WatchRow, type WorkspaceFile } from '@scalphelper/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordItem } from './alertEngine';
import { AlertStore } from './alertStore';
import type { Lane, RunOptions } from './budget';
import type { Pair } from './candleCache';
import { TabAlerts } from './tabAlerts';

const NOW = Date.UTC(2026, 10, 17, 12, 0, 30);
const MIN = 60_000;
const HOUR = 3_600_000;

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: id.replace('USDT_PERP', ''), quote: 'USDT', priceDecimals: 4, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });
const row = (id: string, fundingRate = 0.01): WatchRow => ({ id, price: 1, chgPct: 0, volUsd: 1e8, fundingRate, nextFundingTime: null, oiUsd: null, oiChgPct: null });
/** 80 closed bars rising or falling, then the forming bar. */
const trendBars = (up: boolean): Candle[] => Array.from({ length: 81 }, (_, i) => {
  const c = up ? 100 + i : 200 - i;
  return { t: i * 3600, o: c, h: c + 1, l: c - 1, c, v: 1 };
});
const flatBars: Candle[] = Array.from({ length: 81 }, (_, i) => ({ t: i * 14400, o: 100, h: 100, l: 100, c: 100, v: 1 }));
const points = (values: number[], stepMs: number): RatioPoint[] => values.map((v, i) => ({ t: NOW - (values.length - 1 - i) * stepMs, long: v / 100, short: 1 - v / 100 }));
/** Three trend rows: each one vote, so all up is LONG, all down SHORT, two to one MIXED. */
const TRENDS: ChecklistRow[] = (['4h', '1d', '1h'] as const).map((tf, i) => ({ id: `t${i}`, defId: 'trend', params: { tf } }));

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-tabs-'));
  dirs.push(dir);
  let n = 0;
  const rules = new AlertStore({ dir, log: () => {}, newId: () => `r${++n}` });
  rules.load();
  const base = defaultWorkspaceFile(() => `w${++n}`);
  const state = {
    file: base,
    rows: [row('AUSDT_PERP'), row('BUSDT_PERP')],
    symbols: [sym('AUSDT_PERP'), sym('BUSDT_PERP')],
    /** Per coin and timeframe: rising (true) or falling. */
    up: new Map<string, boolean>(),
    candleCalls: [] as [string, TimeframeId, number, Lane][],
    ratioCalls: [] as { id: string; kind: string; period: string; lane: Lane; options?: RunOptions }[],
    pins: [] as Pair[][],
    fired: [] as { rule: AlertRule; items: RecordItem[]; group?: string }[],
    /** When set, every candle request fails. */
    candlesDown: false,
  };
  const tabs = new TabAlerts({
    workspace: { get: () => state.file },
    store: { snapshot: () => state.rows },
    symbols: { all: () => state.symbols },
    funding: { samples: () => [] },
    ratios: {
      series: async (id, kind, period, lane, options) => {
        state.ratioCalls.push({ id, kind, period, lane, ...(options ? { options } : {}) });
        return { data: period === '5m' ? points([50], 5 * MIN) : points(Array.from({ length: 100 }, (_, i) => i + 1), HOUR), cache: 'hit', upstreamMs: 0 };
      },
    },
    candles: {
      candles: async (id, tf, limit, lane) => {
        state.candleCalls.push([id, tf, limit, lane]);
        if (state.candlesDown) throw new Error('no data');
        const up = state.up.get(`${id}|${tf}`);
        return { data: up === undefined ? flatBars : trendBars(up), cache: 'hit', upstreamMs: 0 };
      },
      setExtraPins: (owner, pairs) => {
        expect(owner).toBe('tabs');
        state.pins.push(pairs);
      },
    },
    rules,
    record: (rule, items, group) => {
      state.fired.push({ rule, items, ...(group ? { group } : {}) });
      return [];
    },
  });
  const withTabs = (file: WorkspaceFile, symbols: string[]): WorkspaceFile => {
    const layout = file.layouts[0]!;
    const tabs = symbols.map((symbolId, i) => ({ id: `tab${i}`, symbolId, panes: [] }));
    return { ...file, layouts: [{ ...layout, state: { ...layout.state, tabs, activeTabId: tabs[0]!.id } }] };
  };
  state.file = withTabs(base, ['AUSDT_PERP']);
  const create = (raw: Record<string, unknown>) => {
    const result = rules.create({ scope: { kind: 'tabs' }, cooldownMs: MIN, ...raw }, { symbols: new Set(), lists: new Set() });
    if (result.status !== 200) throw new Error(result.error);
    return result.rule;
  };
  const trends = (id: string, ups: [boolean, boolean, boolean]) => ['4h', '1d', '1h'].forEach((tf, i) => state.up.set(`${id}|${tf}`, ups[i]!));
  const check = async () => {
    await tabs.check();
    vi.advanceTimersByTime(MIN);
  };
  const items = () => state.fired.flatMap((f) => f.items);
  return { tabs, state, rules, create, withTabs, trends, check, items };
}

describe('TabAlerts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  it('with no lean or crowd rule enabled it fetches nothing', async () => {
    const { state, check } = setup();
    await check();
    expect(state.candleCalls).toEqual([]);
    expect(state.ratioCalls).toEqual([]);
  });

  it('default checklist: only the direction rows are read, and only their needs fetched, in the alerts lane', async () => {
    const { state, create, check } = setup();
    create({ kind: 'lean' });
    await check();
    expect([...new Set(state.candleCalls.map((c) => c[1]))].sort()).toEqual(['1d', '4h']);
    expect(state.candleCalls.every((c) => c[2] === 499 && c[3] === 'alerts')).toBe(true);
    expect([...new Set(state.ratioCalls.map((c) => `${c.kind}:${c.period}`))].sort()).toEqual(['longShort:1h', 'longShort:5m', 'topTraders:1h', 'topTraders:5m']);
    expect(state.ratioCalls.every((c) => c.lane === 'alerts' && c.options?.wanted?.() === true)).toBe(true);
    expect(state.pins.at(-1)).toEqual([
      { symbol: 'AUSDT_PERP', interval: '4h' },
      { symbol: 'AUSDT_PERP', interval: '1d' },
    ]);
  });

  it('a saved checklist decides the rows', async () => {
    const { state, create, check } = setup();
    state.file = { ...state.file, settings: { ...state.file.settings, checklist: TRENDS } };
    create({ kind: 'lean' });
    await check();
    expect([...new Set(state.candleCalls.map((c) => c[1]))].sort()).toEqual(['1d', '1h', '4h']);
    expect(state.ratioCalls).toEqual([]);
  });

  it('lean: a change must hold on two checks in a row; long ↔ short fires; a move to mixed is silent', async () => {
    const { state, create, trends, check, items } = setup();
    state.file = { ...state.file, settings: { ...state.file.settings, checklist: TRENDS } };
    create({ kind: 'lean' });
    trends('AUSDT_PERP', [true, true, false]);
    await check(); // MIXED: armed silently
    trends('AUSDT_PERP', [true, true, true]);
    await check(); // LONG once
    trends('AUSDT_PERP', [true, true, false]);
    await check(); // back to MIXED
    expect(items()).toEqual([]);
    trends('AUSDT_PERP', [true, true, true]);
    await check();
    await check();
    expect(items()).toEqual([{ symbol: 'AUSDT_PERP', title: 'Lean MIXED → LONG · 3 long · 0 short · 0 neutral' }]);
    trends('AUSDT_PERP', [false, false, false]);
    await check();
    await check();
    expect(items().at(-1)).toEqual({ symbol: 'AUSDT_PERP', title: 'Lean LONG → SHORT · 0 long · 3 short · 0 neutral' });
    trends('AUSDT_PERP', [false, false, true]);
    await check();
    await check();
    expect(items().at(-1)).toEqual({ symbol: 'AUSDT_PERP', title: 'Lean SHORT → MIXED · 1 long · 2 short · 0 neutral', silent: true });
  });

  it('lean: a data gap is no reading; the first check after a gap of 2 min only records', async () => {
    const { state, create, trends, check, items } = setup();
    state.file = { ...state.file, settings: { ...state.file.settings, checklist: TRENDS } };
    create({ kind: 'lean' });
    trends('AUSDT_PERP', [true, true, true]);
    await check(); // LONG: armed silently
    state.candlesDown = true;
    await check();
    await check();
    await check();
    expect(items()).toEqual([]); // no "→ NONE"
    state.candlesDown = false;
    await check();
    await check();
    expect(items()).toEqual([]); // LONG again is no change
    state.candlesDown = true;
    await check();
    await check();
    trends('AUSDT_PERP', [false, false, false]);
    state.candlesDown = false;
    await check(); // first after the gap: SHORT recorded, no alert
    await check();
    await check();
    expect(items()).toEqual([]);
  });

  it('lean: a change inside the cooldown is dropped', async () => {
    const { state, create, trends, check, items } = setup();
    state.file = { ...state.file, settings: { ...state.file.settings, checklist: TRENDS } };
    create({ kind: 'lean', cooldownMs: HOUR });
    trends('AUSDT_PERP', [true, true, false]);
    await check();
    trends('AUSDT_PERP', [true, true, true]);
    await check();
    await check();
    trends('AUSDT_PERP', [false, false, false]);
    await check();
    await check();
    expect(items().map((i) => i.title.split(' · ')[0])).toEqual(['Lean MIXED → LONG']);
  });

  it('crowd flip: none → shorts and shorts → longs fire; a move to none is silent', async () => {
    const { state, create, check, items } = setup();
    create({ kind: 'crowdFlip' });
    const funding = (rate: number) => (state.rows = [row('AUSDT_PERP', rate)]);
    funding(0.01);
    await check();
    funding(-0.03);
    await check();
    await check();
    expect(items()).toEqual([{ symbol: 'AUSDT_PERP', title: 'Crowded side none → shorts · shorts crowded (funding only: −0.030 % / 8h) · price flat' }]);
    funding(0.06);
    await check();
    await check();
    expect(items().at(-1)!.title).toBe('Crowded side shorts → longs · longs crowded (funding only: 0.060 % / 8h) · price flat');
    funding(0.01);
    await check();
    await check();
    expect(items().at(-1)).toEqual({ symbol: 'AUSDT_PERP', title: 'Crowded side longs → none · no crowded side', silent: true });
  });

  it('crowd flip uses the Crowded side row of the saved checklist, or its defaults', async () => {
    const { state, create, check } = setup();
    state.file = { ...state.file, settings: { ...state.file.settings, checklist: [{ id: 'c', defId: 'crowdedSide', params: { tf: '1h' } }, ...TRENDS.slice(0, 1)] } };
    create({ kind: 'crowdFlip' });
    await check();
    expect([...new Set(state.candleCalls.map((c) => c[1]))]).toEqual(['1h']);
  });

  it('a tab closed in the workspace stops its fetches and unpins it; a coin in two tabs counts once', async () => {
    const { state, create, withTabs, check } = setup();
    create({ kind: 'lean' });
    state.file = withTabs(state.file, ['AUSDT_PERP', 'BUSDT_PERP', 'AUSDT_PERP']);
    await check();
    expect(new Set(state.candleCalls.map((c) => c[0]))).toEqual(new Set(['AUSDT_PERP', 'BUSDT_PERP']));
    expect(state.candleCalls.filter((c) => c[0] === 'AUSDT_PERP' && c[1] === '4h')).toHaveLength(1);
    state.candleCalls = [];
    state.file = withTabs(state.file, ['AUSDT_PERP']);
    await check();
    expect(new Set(state.candleCalls.map((c) => c[0]))).toEqual(new Set(['AUSDT_PERP']));
    expect(state.pins.at(-1)!.map((p) => p.symbol)).toEqual(['AUSDT_PERP', 'AUSDT_PERP']);
  });

  it('switching the rules off unpins everything', async () => {
    const { state, rules, create, check } = setup();
    const rule = create({ kind: 'lean' });
    await check();
    rules.replace(rule.id, { ...rule, enabled: false }, { symbols: new Set(), lists: new Set() });
    await check();
    expect(state.pins.at(-1)).toEqual([]);
  });
});
