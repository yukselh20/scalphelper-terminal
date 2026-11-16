import { describe, expect, it } from 'vitest';
import { legendGroups } from './legendLayout';
import type { LegendRow } from './paneEngine';

const row = (instanceId: string, paneIndex: number): LegendRow => ({
  instanceId,
  label: instanceId,
  unavailable: false,
  visible: true,
  placement: paneIndex === 0 ? 'overlay' : 'pane',
  hasInputs: true,
  values: [],
  paneIndex,
});

const TEMPLATE_ROWS = [row('bb', 0), row('vol', 1), row('oi', 2), row('rsi', 3), row('stoch', 4)];
const BOXES = [
  { top: 0, height: 300 },
  { top: 301, height: 100 },
  { top: 402, height: 100 },
  { top: 503, height: 100 },
  { top: 604, height: 100 },
];

describe('legendGroups', () => {
  it('makes one group per pane of the template, at the top of its pane and clear of the axis', () => {
    const groups = legendGroups(TEMPLATE_ROWS, BOXES, 64);
    expect(groups.map((g) => g.paneIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(groups.map((g) => g.top)).toEqual([2, 303, 404, 505, 606]);
    expect(groups.map((g) => g.right)).toEqual([68, 68, 68, 68, 68]);
    expect(groups.map((g) => g.maxHeight)).toEqual([298, 98, 98, 98, 98]);
    expect(groups.map((g) => g.rows.map((r) => r.instanceId))).toEqual([['bb'], ['vol'], ['oi'], ['rsi'], ['stoch']]);
  });

  it('keeps several overlays together in the price pane, in order', () => {
    const groups = legendGroups([row('bb', 0), row('ema', 0), row('vol', 1)], BOXES.slice(0, 2), 64);
    expect(groups[0]!.rows.map((r) => r.instanceId)).toEqual(['bb', 'ema']);
  });

  it('leaves out a pane under 18 px high', () => {
    const boxes = [{ top: 0, height: 300 }, { top: 301, height: 10 }, { top: 312, height: 100 }];
    const groups = legendGroups([row('bb', 0), row('vol', 1), row('rsi', 2)], boxes, 64);
    expect(groups.map((g) => g.paneIndex)).toEqual([0, 2]);
  });

  it('puts a row whose pane has no box into the price pane group', () => {
    const groups = legendGroups([row('bb', 0), row('vol', 1), row('rsi', 7)], BOXES.slice(0, 2), 64);
    expect(groups.map((g) => [g.paneIndex, g.rows.map((r) => r.instanceId)])).toEqual([
      [0, ['bb', 'rsi']],
      [1, ['vol']],
    ]);
  });

  it('has no group for a pane without rows', () => {
    expect(legendGroups([row('vol', 1)], BOXES, 64).map((g) => g.paneIndex)).toEqual([1]);
    expect(legendGroups([], BOXES, 64)).toEqual([]);
  });

  it('puts everything in one group at the top before the chart has reported its panes', () => {
    const groups = legendGroups(TEMPLATE_ROWS, [], 64);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ paneIndex: 0, top: 2, right: 68 });
    expect(groups[0]!.rows).toHaveLength(5);
  });
});
