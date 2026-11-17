import { describe, expect, it } from 'vitest';
import type { AlertCondition } from './alerts';
import type { Stage1Pick } from './alertSetup';
import { SETUP_ARMED, eventStep, newerDivergence, shortlistStep, type EventInput } from './setupFiring';

const MIN = 60_000;
const T = Date.UTC(2026, 10, 18, 12, 0);
const pick = (symbol: string, gainRank: number): Stage1Pick => ({ symbol, gainRank, volRank: gainRank, of: 100, chgPct: 50 - gainRank, volUsd: 1e8 });
const picks = (n: number) => Array.from({ length: n }, (_, i) => pick(`C${i}`, i + 1));
const green = () => true;

describe('shortlistStep', () => {
  it('a listed coin missing from the picks leaves', () => {
    const r = shortlistStep({ list: ['A', 'B'], admitted: [] }, [pick('A', 1)], green, 15, T);
    expect(r.state.list).toEqual(['A']);
    expect(r.left).toEqual(['B']);
  });

  it('a listed coin whose day turned red leaves; one whose day is unknown stays', () => {
    const daily = (s: string) => (s === 'A' ? false : null);
    const r = shortlistStep({ list: ['A', 'B'], admitted: [] }, [pick('A', 1), pick('B', 2)], daily, 15, T);
    expect(r.state.list).toEqual(['B']);
    expect(r.left).toEqual(['A']);
  });

  it('20 picks with cap 15: 15 listed in gain-rank order', () => {
    const r = shortlistStep({ list: [], admitted: [] }, picks(20), green, 15, T);
    expect(r.state.list).toEqual(picks(15).map((p) => p.symbol));
    expect(r.joined).toHaveLength(15);
  });

  it('at most cap admissions in any 5 minutes', () => {
    const first = shortlistStep({ list: [], admitted: [] }, picks(15), green, 15, T);
    // All 15 leave, a new one comes 4 minutes later: the window is still full.
    const later = shortlistStep(first.state, [pick('NEW', 1)], green, 15, T + 4 * MIN);
    expect(later.state.list).toEqual([]);
    const after = shortlistStep(later.state, [pick('NEW', 1)], green, 15, T + 5 * MIN + 1);
    expect(after.state.list).toEqual(['NEW']);
    expect(after.state.admitted).toEqual([T + 5 * MIN + 1]);
  });

  it('cap Infinity admits every pick', () => {
    const r = shortlistStep({ list: [], admitted: [] }, picks(20), green, Infinity, T);
    expect(r.state.list).toHaveLength(20);
  });

  it('a pick with room whose day is unknown is asked for, not listed', () => {
    const r = shortlistStep({ list: [], admitted: [] }, [pick('A', 1)], () => null, 15, T);
    expect(r.state.list).toEqual([]);
    expect(r.needDaily).toEqual(['A']);
  });

  it('a listed coin whose day is unknown (after 00:00 UTC) stays and is asked for', () => {
    const r = shortlistStep({ list: ['A'], admitted: [] }, [pick('A', 1)], () => null, 15, T);
    expect(r.state.list).toEqual(['A']);
    expect(r.needDaily).toEqual(['A']);
  });

  it('a pick without room is neither listed nor asked for', () => {
    const full = { list: picks(2).map((p) => p.symbol), admitted: [T, T] };
    const r = shortlistStep(full, [...picks(2), pick('X', 3)], (s) => (s === 'X' ? null : true), 2, T);
    expect(r.needDaily).toEqual([]);
    expect(r.state.list).toEqual(['C0', 'C1']);
  });
});

const held = (n = 5, value: boolean | null = true): AlertCondition[] => Array.from({ length: n }, (_, i) => ({ label: `c${i}`, held: value, text: '' }));
const input = (patch: Partial<EventInput>): EventInput => ({ conditions: held(), divKey: 'bull:1:2', seen: undefined, arming: false, cooldownUntil: undefined, cooldownMs: 4 * 60 * MIN, now: T, ...patch });

describe('eventStep', () => {
  it('an n/a condition leaves the state as it was', () => {
    const conditions = held();
    conditions[3] = { label: 'c3', held: null, text: 'n/a' };
    expect(eventStep(input({ conditions, seen: 'bull:1:2' }))).toEqual({ seen: 'bull:1:2', fire: false });
  });

  it('all five true after nothing seen fires and starts the cooldown', () => {
    expect(eventStep(input({}))).toEqual({ seen: 'bull:1:2', fire: true, cooldownUntil: T + 4 * 60 * MIN });
  });

  it('all five true while arming is seen, not fired', () => {
    const r = eventStep(input({ arming: true }));
    expect(r.fire).toBe(false);
    expect(r.seen).toBe('bull:1:2');
  });

  it('one false forgets the seen divergence', () => {
    const conditions = held();
    conditions[0] = { label: 'c0', held: false, text: '' };
    expect(eventStep(input({ conditions, seen: 'bull:1:2' }))).toEqual({ seen: undefined, fire: false });
  });

  it('a newer divergence while all hold fires', () => {
    const r = eventStep(input({ seen: 'bull:1:2', divKey: 'bull:1:3' }));
    expect(r.fire).toBe(true);
    expect(r.seen).toBe('bull:1:3');
  });

  it('an older divergence showing again neither fires nor replaces the seen one', () => {
    const r = eventStep(input({ seen: 'bull:1:2', divKey: 'bull:1:1' }));
    expect(r).toEqual({ seen: 'bull:1:2', fire: false });
  });

  it('an event inside the cooldown is dropped, but the seen divergence moves on', () => {
    const r = eventStep(input({ seen: 'bull:1:2', divKey: 'bull:1:3', cooldownUntil: T + MIN }));
    expect(r).toEqual({ seen: 'bull:1:3', fire: false });
  });

  it('an armed coin all true is not fired and takes the divergence as seen', () => {
    expect(eventStep(input({ seen: SETUP_ARMED }))).toEqual({ seen: 'bull:1:2', fire: false });
  });

  it('no divergence key (condition assumed) fires on false → true only', () => {
    expect(eventStep(input({ divKey: null })).fire).toBe(true);
    expect(eventStep(input({ divKey: null, seen: '' })).fire).toBe(false);
  });
});

describe('newerDivergence', () => {
  it('compares the second pivot times', () => {
    expect(newerDivergence('bull:1:2', 'bull:1:3')).toBe(true);
    expect(newerDivergence('bull:1:3', 'hiddenBull:0:2')).toBe(false);
    expect(newerDivergence('', 'bull:1:3')).toBe(false);
  });
});
