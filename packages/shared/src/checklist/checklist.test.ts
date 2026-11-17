import { cleanParams } from '../indicators/registry';
import { describe, expect, it } from 'vitest';
import { checklistNeeds, defaultChecklist, evaluateChecklist, getCheck, leanOf, missing, type EvaluatedRow } from './registry';
import { checkData } from './testData';
import { needKey, type CheckResult, type ChecklistRow } from './types';

let n = 0;
const row = (role: 'direction' | 'condition', lean: CheckResult['lean'], voteGroup?: string): EvaluatedRow => ({
  id: `r${++n}`,
  defId: 'x',
  label: 'x',
  role,
  ...(voteGroup ? { voteGroup } : {}),
  unavailable: false,
  result: { lean, text: '' },
});
const dir = (lean: CheckResult['lean'], group?: string) => row('direction', lean, group);
const times = (count: number, make: () => EvaluatedRow) => Array.from({ length: count }, make);

describe('leanOf', () => {
  it('leanOf: a lead of 2 is a lean, a lead of 1 is mixed', () => {
    expect(leanOf([...times(3, () => dir('long')), dir('short')])).toEqual({ lean: 'long', long: 3, short: 1, neutral: 0 });
    expect(leanOf([dir('long'), dir('long'), dir('short'), dir('neutral')])).toEqual({ lean: 'mixed', long: 2, short: 1, neutral: 1 });
    expect(leanOf([...times(3, () => dir('short')), dir('neutral')]).lean).toBe('short');
  });

  it('leanOf: fewer than 3 votes is none', () => {
    expect(leanOf([dir('long'), dir('long'), ...times(5, () => dir('na'))])).toEqual({ lean: 'none', long: 2, short: 0, neutral: 0 });
  });

  it('leanOf: RSI 4h and Stoch 4h bullish alone are one long vote and no lean', () => {
    const rows = [dir('long', 'div:4h'), dir('long', 'div:4h'), dir('neutral'), dir('neutral'), dir('neutral')];
    expect(leanOf(rows)).toEqual({ lean: 'mixed', long: 1, short: 0, neutral: 3 });
  });

  it('leanOf: a group with one long and one short member is one neutral vote', () => {
    const rows = [dir('long', 'div:4h'), dir('short', 'div:4h'), dir('long'), dir('long')];
    expect(leanOf(rows)).toEqual({ lean: 'long', long: 2, short: 0, neutral: 1 });
  });

  it('leanOf: one member long and the other neutral or na is one long vote', () => {
    expect(leanOf([dir('long', 'g'), dir('neutral', 'g'), dir('neutral'), dir('neutral')])).toEqual({ lean: 'mixed', long: 1, short: 0, neutral: 2 });
    expect(leanOf([dir('long', 'g'), dir('na', 'g'), dir('neutral'), dir('neutral')])).toEqual({ lean: 'mixed', long: 1, short: 0, neutral: 2 });
    expect(leanOf([dir('neutral', 'g'), dir('na', 'g'), dir('long'), dir('long')])).toEqual({ lean: 'long', long: 2, short: 0, neutral: 1 });
  });

  it('leanOf: a group whose members are all na is no vote', () => {
    expect(leanOf([dir('na', 'div:4h'), dir('na', 'div:4h'), dir('long'), dir('long')])).toEqual({ lean: 'none', long: 2, short: 0, neutral: 0 });
  });

  it('leanOf: groups with different names vote separately', () => {
    expect(leanOf([dir('long', 'div:4h'), dir('long', 'div:1d'), dir('long')])).toEqual({ lean: 'long', long: 3, short: 0, neutral: 0 });
  });

  it('leanOf ignores condition rows', () => {
    expect(leanOf([row('condition', 'long'), row('condition', 'long'), row('condition', 'long'), dir('long')])).toEqual({ lean: 'none', long: 1, short: 0, neutral: 0 });
  });
});

describe('evaluateChecklist', () => {
  it('evaluateChecklist marks an unknown row as unavailable and keeps it', () => {
    const { rows, lean } = evaluateChecklist([{ id: 'a', defId: 'someFutureRow', params: { x: 1 } }], checkData());
    expect(rows).toEqual([{ id: 'a', defId: 'someFutureRow', label: 'someFutureRow', role: 'condition', unavailable: true, result: { lean: 'na', text: 'unavailable' } }]);
    expect(lean.lean).toBe('none');
  });

  it('evaluateChecklist turns a throwing row into n/a · error', () => {
    // Candles that are not candles make the trend row throw.
    const data = checkData({ candles: { '4h': new Array(80).fill(null) } });
    const { rows } = evaluateChecklist([{ id: 't', defId: 'trend', params: { tf: '4h' } }], data);
    expect(rows[0]!.result).toEqual({ lean: 'na', text: 'n/a · error' });
    expect(rows[0]!.label).toBe('Trend 4h');
  });

  it('evaluates rows in order with their labels and roles', () => {
    const { rows } = evaluateChecklist(defaultChecklist(), checkData());
    expect(rows.slice(0, 2).map((r) => [r.label, r.role])).toEqual([['Volume', 'condition'], ['Funding', 'direction']]);
    expect(rows.every((r) => r.result.lean === 'na')).toBe(true);
  });
});

describe('needs', () => {
  it('missing reports the reason, or loading when there is none', () => {
    const data = checkData({ reasons: { 'oi:4h': 'waiting for Binance limit' } });
    expect(missing(data, { kind: 'oi', tf: '4h' })).toEqual({ lean: 'na', text: 'n/a · waiting for Binance limit' });
    expect(missing(data, { kind: 'candles', tf: '1d' })).toEqual({ lean: 'na', text: 'n/a · loading' });
    expect(missing(data, { kind: 'row' })).toEqual({ lean: 'na', text: 'n/a · loading' });
    expect(missing(checkData({ candles: { '1d': [] } }), { kind: 'candles', tf: '1d' })).toBeNull();
  });

  it('needKey names each need', () => {
    expect([needKey({ kind: 'candles', tf: '4h' }), needKey({ kind: 'oi', tf: '1h' }), needKey({ kind: 'row' })]).toEqual(['candles:4h', 'oi:1h', 'row']);
  });

  it('needKey names the Milestone 3 needs', () => {
    expect([needKey({ kind: 'ratio', ratio: 'longShort', period: '5m' }), needKey({ kind: 'fundingHist' }), needKey({ kind: 'depth' })]).toEqual([
      'ratio:longShort:5m',
      'fundingHist',
      'depth',
    ]);
  });

  it('missing covers ratios, funding samples and depth', () => {
    const ratio = { kind: 'ratio', ratio: 'topTraders', period: '1h' } as const;
    const empty = checkData();
    expect(missing(empty, ratio)).toEqual({ lean: 'na', text: 'n/a · loading' });
    expect(missing(empty, { kind: 'fundingHist' })).toEqual({ lean: 'na', text: 'n/a · loading' });
    expect(missing(empty, { kind: 'depth' })).toEqual({ lean: 'na', text: 'n/a · loading' });
    const why = checkData({ reasons: { 'ratio:topTraders:1h': 'waiting for Binance limit', fundingHist: 'no data', depth: 'order book syncing' } });
    expect(missing(why, ratio)).toEqual({ lean: 'na', text: 'n/a · waiting for Binance limit' });
    expect(missing(why, { kind: 'fundingHist' })).toEqual({ lean: 'na', text: 'n/a · no data' });
    expect(missing(why, { kind: 'depth' })).toEqual({ lean: 'na', text: 'n/a · order book syncing' });
    const present = checkData({ ratios: { 'topTraders:1h': [] }, fundingHist: [], depth: { t: 1, bidPct: 50, avgBidPct: 50, bandPct: 1 } });
    expect(missing(present, ratio)).toBeNull();
    expect(missing(present, { kind: 'fundingHist' })).toBeNull();
    expect(missing(present, { kind: 'depth' })).toBeNull();
  });

  it('checklistNeeds lists each need once', () => {
    const rows: ChecklistRow[] = [
      { id: 'a', defId: 'volume', params: {} },
      { id: 'b', defId: 'funding', params: {} },
      { id: 'c', defId: 'trend', params: { tf: '4h' } },
      { id: 'd', defId: 'trend', params: { tf: '1d' } },
      { id: 'e', defId: 'unknown', params: {} },
    ];
    expect(checklistNeeds(rows).map(needKey)).toEqual(['row', 'candles:4h', 'candles:1d']);
  });
});

describe('crowd vote and default rows', () => {
  const asRow = (defId: string, lean: CheckResult['lean']): EvaluatedRow => {
    const def = getCheck(defId)!;
    const voteGroup = def.voteGroup?.(cleanParams(def, {}));
    return { id: defId, defId, label: defId, role: def.role, ...(voteGroup ? { voteGroup } : {}), unavailable: false, result: { lean, text: '' } };
  };
  const CROWD = ['funding', 'fundingTrend', 'longShort', 'topTraders', 'crowdedSide'];

  it('the five crowd rows all long are one vote, not a lean', () => {
    expect(leanOf(CROWD.map((id) => asRow(id, 'long')))).toEqual({ lean: 'none', long: 1, short: 0, neutral: 0 });
  });

  it('the crowd plus trend 4h and trend 1d long is a long lean of 3', () => {
    const rows = [...CROWD.map((id) => asRow(id, 'long')), { ...asRow('trend', 'long'), id: 't4' }, { ...asRow('trend', 'long'), id: 't1' }];
    expect(leanOf(rows)).toEqual({ lean: 'long', long: 3, short: 0, neutral: 0 });
  });

  it('funding long and long/short short are one neutral vote', () => {
    expect(leanOf([asRow('funding', 'long'), asRow('longShort', 'short')])).toEqual({ lean: 'none', long: 0, short: 0, neutral: 1 });
  });

  it('defaultChecklist has the 15 rows in order', () => {
    expect(defaultChecklist().map((r) => [r.id, r.defId, r.params])).toEqual([
      ['default-0', 'volume', {}],
      ['default-1', 'funding', {}],
      ['default-2', 'fundingTrend', {}],
      ['default-3', 'longShort', {}],
      ['default-4', 'topTraders', {}],
      ['default-5', 'crowdedSide', { tf: '4h' }],
      ['default-6', 'priceOi', { tf: '4h' }],
      ['default-7', 'exposure', {}],
      ['default-8', 'depth', {}],
      ['default-9', 'trend', { tf: '4h' }],
      ['default-10', 'trend', { tf: '1d' }],
      ['default-11', 'rsiDiv', { tf: '4h' }],
      ['default-12', 'rsiDiv', { tf: '1d' }],
      ['default-13', 'stochDiv', { tf: '4h' }],
      ['default-14', 'stochDiv', { tf: '1d' }],
    ]);
  });

  it('the default rows need each Milestone 3 data kind once', () => {
    const keys = checklistNeeds(defaultChecklist()).map(needKey);
    for (const key of ['ratio:longShort:5m', 'ratio:longShort:1h', 'ratio:topTraders:5m', 'ratio:topTraders:1h', 'ratio:exposure:5m', 'fundingHist', 'depth', 'candles:1m']) {
      expect(keys.filter((k) => k === key)).toHaveLength(1);
    }
  });
});
