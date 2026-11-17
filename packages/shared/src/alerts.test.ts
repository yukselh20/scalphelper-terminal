import { describe, expect, it } from 'vitest';
import {
  ALERT_DEFAULTS,
  ALERTS_EXPORT_FORMAT,
  DEFAULT_COOLDOWN_MS,
  SETUP_LONG_ID,
  SETUP_SHORT_ID,
  alertsExport,
  defaultSetupRules,
  parseAlertsExport,
  scopeSymbols,
  tabSymbols,
  validateRule,
  type AlertKind,
} from './alerts';
import { symbolInfo } from './checklist/testData';
import { defaultWorkspaceFile, type WorkspaceFile } from './workspaceFile';

let n = 0;
const ids = () => () => `id${++n}`;
const ctx = { symbols: new Set(['HUMAUSDT_PERP', 'BTCUSDT_PERP']), lists: new Set(['signals']) };
const coin = { kind: 'coin', symbol: 'HUMAUSDT_PERP' } as const;
const market = { kind: 'market', market: 'crypto' } as const;

describe('validateRule', () => {
  const minimal: Record<AlertKind, unknown> = {
    setup: { kind: 'setup', scope: market },
    price: { kind: 'price', scope: coin, params: { level: 0.0102 } },
    oiChange: { kind: 'oiChange', scope: market },
    fundingLevel: { kind: 'fundingLevel', scope: { kind: 'list', listId: 'signals' } },
    fundingTrend: { kind: 'fundingTrend', scope: coin },
    lean: { kind: 'lean', scope: { kind: 'tabs' } },
    crowdFlip: { kind: 'crowdFlip', scope: { kind: 'tabs' } },
  };

  for (const kind of Object.keys(minimal) as AlertKind[]) {
    it(`accepts a ${kind} rule with only kind and scope, filling defaults`, () => {
      const result = validateRule(minimal[kind], ctx);
      if (!result.ok) throw new Error(result.error);
      expect(result.rule.kind).toBe(kind);
      expect(result.rule.enabled).toBe(true);
      expect(result.rule.cooldownMs).toBe(DEFAULT_COOLDOWN_MS[kind]);
      expect(result.rule.name.length).toBeGreaterThan(0);
      const expected = kind === 'price' ? { ...ALERT_DEFAULTS.price, level: 0.0102 } : ALERT_DEFAULTS[kind];
      expect(result.rule.params).toEqual(expected);
    });
  }

  it('keeps given values', () => {
    const result = validateRule({ kind: 'oiChange', scope: coin, name: 'OI jump', enabled: false, cooldownMs: 120_000, params: { windowMin: 60, thresholdPct: 0.1, direction: 'fall' } }, ctx);
    if (!result.ok) throw new Error(result.error);
    expect(result.rule).toMatchObject({ name: 'OI jump', enabled: false, cooldownMs: 120_000, params: { windowMin: 60, thresholdPct: 0.1, direction: 'fall' } });
  });

  it('the defaults are the spec values', () => {
    expect(ALERT_DEFAULTS.setup).toEqual({
      side: 'long', topN: 10, maxRank: 30, minVolUsd: 50_000_000, confirmPercentile: true, lowPct: 20, highPct: 80, days: 7,
      divTf: '4h', osc: 'either', hidden: true, fresh: 12, right: 2, left: 5, min: 5, max: 60, zone: false, shortlistCap: 15,
    });
    expect(ALERT_DEFAULTS.oiChange).toEqual({ windowMin: 15, thresholdPct: 5, direction: 'rise' });
    expect(ALERT_DEFAULTS.fundingLevel).toEqual({ comparison: 'atOrBelow', per8hPct: -0.05 });
    expect(ALERT_DEFAULTS.fundingTrend).toEqual({ direction: 'falling', window: 30, minMove: 0.05, stepShare: 60, maxStep: 50, requireVolume: false });
    expect(DEFAULT_COOLDOWN_MS.setup).toBe(4 * 3_600_000);
    expect(DEFAULT_COOLDOWN_MS.price).toBe(3_600_000);
    expect(DEFAULT_COOLDOWN_MS.lean).toBe(3_600_000);
  });

  const refused: [string, unknown][] = [
    ['an unknown kind', { kind: 'volumeSpike', scope: market }],
    ['a setup with a coin scope', { kind: 'setup', scope: coin }],
    ['a setup with a list scope', { kind: 'setup', scope: { kind: 'list', listId: 'signals' } }],
    ['lean with a market scope', { kind: 'lean', scope: market }],
    ['crowdFlip with a coin scope', { kind: 'crowdFlip', scope: coin }],
    ['oiChange with the tabs scope', { kind: 'oiChange', scope: { kind: 'tabs' } }],
    ['a price without a coin scope', { kind: 'price', scope: market, params: { level: 1 } }],
    ['a price without a level', { kind: 'price', scope: coin }],
    ['a price with a level of 0', { kind: 'price', scope: coin, params: { level: 0 } }],
    ['an unknown symbol', { kind: 'price', scope: { kind: 'coin', symbol: 'NOPEUSDT_PERP' }, params: { level: 1 } }],
    ['an unknown list id', { kind: 'oiChange', scope: { kind: 'list', listId: 'x' } }],
    ['an unknown market', { kind: 'oiChange', scope: { kind: 'market', market: 'forex' } }],
    ['windowMin 61', { kind: 'oiChange', scope: coin, params: { windowMin: 61 } }],
    ['windowMin 7.5', { kind: 'oiChange', scope: coin, params: { windowMin: 7.5 } }],
    ['cooldown 30 s', { kind: 'oiChange', scope: coin, cooldownMs: 30_000 }],
    ['cooldown over 24 h', { kind: 'oiChange', scope: coin, cooldownMs: 86_400_001 }],
    ['topN 0', { kind: 'setup', scope: market, params: { topN: 0 } }],
    ['a bad direction', { kind: 'oiChange', scope: coin, params: { direction: 'up' } }],
    ['a name over 40 characters', { kind: 'oiChange', scope: coin, name: 'x'.repeat(41) }],
    ['a blank name', { kind: 'oiChange', scope: coin, name: '   ' }],
    ['a name with buy', { kind: 'oiChange', scope: coin, name: 'Buy the dip' }],
    ['a name with sell', { kind: 'oiChange', scope: coin, name: 'oversELL' }],
    ['not an object', 'price'],
  ];
  for (const [what, raw] of refused) {
    it(`refuses ${what}`, () => {
      const result = validateRule(raw, ctx);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    });
  }

  it('the range error names the input and its range', () => {
    const result = validateRule({ kind: 'oiChange', scope: coin, params: { windowMin: 61 } }, ctx);
    expect(result).toEqual({ ok: false, error: 'Window (minutes): 5 to 60' });
  });
});

describe('scopeSymbols and tabSymbols', () => {
  const symbols = [symbolInfo({ id: 'AUSDT_PERP' }), symbolInfo({ id: 'BUSDT_PERP' }), symbolInfo({ id: 'XAUUSDT_PERP', kind: 'tradfi' })];
  const withList = (file: WorkspaceFile): WorkspaceFile => ({ ...file, lists: [...file.lists, { id: 'L1', name: 'Mine', symbols: ['BUSDT_PERP', 'GONEUSDT_PERP', 'AUSDT_PERP'] }] });

  it('a market scope returns the symbols of that market', () => {
    const file = defaultWorkspaceFile(ids());
    expect(scopeSymbols({ kind: 'market', market: 'crypto' }, symbols, file)).toEqual({ ids: ['AUSDT_PERP', 'BUSDT_PERP'] });
    expect(scopeSymbols({ kind: 'market', market: 'tradfi' }, symbols, file)).toEqual({ ids: ['XAUUSDT_PERP'] });
    expect(scopeSymbols({ kind: 'market', market: 'all' }, symbols, file)).toEqual({ ids: ['AUSDT_PERP', 'BUSDT_PERP', 'XAUUSDT_PERP'] });
  });

  it('a list scope returns its ids that are still listed, in list order', () => {
    const file = withList(defaultWorkspaceFile(ids()));
    expect(scopeSymbols({ kind: 'list', listId: 'L1' }, symbols, file)).toEqual({ ids: ['BUSDT_PERP', 'AUSDT_PERP'] });
  });

  it('a missing list gives a note', () => {
    expect(scopeSymbols({ kind: 'list', listId: 'L1' }, symbols, defaultWorkspaceFile(ids()))).toEqual({ note: 'list removed' });
  });

  it('a delisted coin gives a note; a listed one itself', () => {
    const file = defaultWorkspaceFile(ids());
    expect(scopeSymbols({ kind: 'coin', symbol: 'GONEUSDT_PERP' }, symbols, file)).toEqual({ note: 'symbol no longer listed' });
    expect(scopeSymbols({ kind: 'coin', symbol: 'AUSDT_PERP' }, symbols, file)).toEqual({ ids: ['AUSDT_PERP'] });
  });

  it('tabSymbols: two tabs on one coin give one id, only the active layout counts', () => {
    const file = defaultWorkspaceFile(ids());
    const layout = file.layouts[0]!;
    const tab = (id: string, symbolId: string) => ({ id, symbolId, panes: [] });
    const active = { ...layout, state: { ...layout.state, tabs: [tab('t1', 'BUSDT_PERP'), tab('t2', 'AUSDT_PERP'), tab('t3', 'BUSDT_PERP')] } };
    const other = { ...layout, id: 'other', name: 'Other', state: { ...layout.state, tabs: [tab('t4', 'XAUUSDT_PERP')] } };
    const two: WorkspaceFile = { ...file, layouts: [active, other], activeLayoutId: active.id };
    expect(tabSymbols(two)).toEqual(['BUSDT_PERP', 'AUSDT_PERP']);
    expect(scopeSymbols({ kind: 'tabs' }, symbols, two)).toEqual({ ids: ['BUSDT_PERP', 'AUSDT_PERP'] });
  });
});

describe('export format', () => {
  it('round-trips the rules', () => {
    const rules = defaultSetupRules(1000);
    const fired = { ...rules[0]!, firedAt: 2000 };
    const parsed = parseAlertsExport(JSON.parse(JSON.stringify(alertsExport([fired, rules[1]!]))));
    expect(parsed).toEqual({ ok: true, rules: [fired, rules[1]] });
    expect(alertsExport(rules)).toEqual({ format: ALERTS_EXPORT_FORMAT, version: 1, rules });
  });

  it('refuses another format, another version and missing rules', () => {
    expect(parseAlertsExport({ format: 'scalphelper-workspace', version: 1, rules: [] }).ok).toBe(false);
    expect(parseAlertsExport({ format: ALERTS_EXPORT_FORMAT, version: 2, rules: [] }).ok).toBe(false);
    expect(parseAlertsExport({ format: ALERTS_EXPORT_FORMAT, version: 1 }).ok).toBe(false);
    expect(parseAlertsExport(null).ok).toBe(false);
  });
});

describe('defaultSetupRules', () => {
  it('Long on, Short off, hidden divergences on, market crypto', () => {
    const [long, short] = defaultSetupRules(5);
    expect(long).toMatchObject({ id: SETUP_LONG_ID, kind: 'setup', name: 'Long setup', enabled: true, scope: market, createdAt: 5, cooldownMs: 4 * 3_600_000 });
    expect(short).toMatchObject({ id: SETUP_SHORT_ID, kind: 'setup', name: 'Short setup', enabled: false, scope: market });
    expect(long!.kind === 'setup' && long!.params.side).toBe('long');
    expect(short!.kind === 'setup' && short!.params.side).toBe('short');
    expect(long!.kind === 'setup' && long!.params.hidden).toBe(true);
  });

  it('the setup rules pass the validator', () => {
    for (const rule of defaultSetupRules(5)) expect(validateRule(rule, ctx)).toEqual({ ok: true, rule });
  });
});
