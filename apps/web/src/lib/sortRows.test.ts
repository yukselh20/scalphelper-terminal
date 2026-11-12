import type { WatchRow } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { sortRows } from './sortRows';

const row = (id: string, patch: Partial<WatchRow> = {}): WatchRow => ({
  id,
  price: null,
  chgPct: null,
  volUsd: null,
  fundingRate: null,
  nextFundingTime: null,
  oiUsd: null,
  oiChgPct: null,
  ...patch,
});
const ids = (rows: WatchRow[]) => rows.map((r) => r.id);

describe('sortRows', () => {
  const rows = [row('B', { volUsd: 5 }), row('A', { volUsd: 50 }), row('C', { volUsd: 1 })];

  it('sorts numbers in both directions', () => {
    expect(ids(sortRows(rows, 'volUsd', 'desc'))).toEqual(['A', 'B', 'C']);
    expect(ids(sortRows(rows, 'volUsd', 'asc'))).toEqual(['C', 'B', 'A']);
  });

  it('puts rows with no value last in both directions', () => {
    const withGaps = [row('N1'), row('A', { oiUsd: 3 }), row('N2'), row('B', { oiUsd: 9 })];
    expect(ids(sortRows(withGaps, 'oiUsd', 'desc'))).toEqual(['B', 'A', 'N1', 'N2']);
    expect(ids(sortRows(withGaps, 'oiUsd', 'asc'))).toEqual(['A', 'B', 'N1', 'N2']);
  });

  it('sorts negative and positive changes correctly', () => {
    const changes = [row('A', { chgPct: -3 }), row('B', { chgPct: 7 }), row('C', { chgPct: 0 })];
    expect(ids(sortRows(changes, 'chgPct', 'desc'))).toEqual(['B', 'C', 'A']);
  });

  it('sorts by symbol alphabetically', () => {
    expect(ids(sortRows(rows, 'symbol', 'asc'))).toEqual(['A', 'B', 'C']);
    expect(ids(sortRows(rows, 'symbol', 'desc'))).toEqual(['C', 'B', 'A']);
  });

  it('keeps the incoming order for equal values', () => {
    const equal = [row('Z', { price: 1 }), row('M', { price: 1 }), row('A', { price: 1 })];
    expect(ids(sortRows(equal, 'price', 'desc'))).toEqual(['Z', 'M', 'A']);
    expect(ids(sortRows(equal, 'price', 'asc'))).toEqual(['Z', 'M', 'A']);
  });

  it('does not change the input array', () => {
    const copy = [...rows];
    sortRows(rows, 'volUsd', 'asc');
    expect(rows).toEqual(copy);
  });
});
