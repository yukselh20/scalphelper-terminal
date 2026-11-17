import { describe, expect, it } from 'vitest';
import { DepthBook, parseDepthEvent, type DepthEvent, type DepthSnapshot } from './depthBook';
import { fixture } from './testFixtures';

const snapshot = fixture<DepthSnapshot>('depth.snapshot.1000PEPEUSDT.json');
const events = fixture<{ events: DepthEvent[] }>('ws.depth.1000PEPEUSDT.json').events;

describe('DepthBook sync (recorded snapshot and events)', () => {
  it('buffers before the snapshot, syncs, then applies', () => {
    const book = new DepthBook(1);
    for (const e of events.slice(0, 10)) expect(book.onEvent(e)).toBe('buffered');
    expect(book.synced).toBe(false);
    expect(book.setSnapshot(snapshot)).toBe('synced');
    expect(book.synced).toBe(true);
    for (const e of events.slice(10)) expect(book.onEvent(e)).toBe('applied');
    const reading = book.reading();
    expect(reading).not.toBeNull();
    expect(reading!.bidPct).toBeGreaterThan(0);
    expect(reading!.bidPct).toBeLessThan(100);
  });

  it('syncs when the snapshot is newer than every buffered event, and checks the next one against it', () => {
    const book = new DepthBook(1);
    for (const e of events.slice(0, 5)) book.onEvent(e);
    expect(book.setSnapshot(snapshot)).toBe('synced');
    // Event 5 is the one whose range holds the snapshot's lastUpdateId.
    expect(book.onEvent(events[5]!)).toBe('applied');
    expect(book.onEvent(events[6]!)).toBe('applied');
  });

  it('reports a gap when pu is not the previous u, and is then unsynced and empty', () => {
    const book = new DepthBook(1);
    for (const e of events.slice(0, 10)) book.onEvent(e);
    book.setSnapshot(snapshot);
    expect(book.onEvent(events[10]!)).toBe('applied');
    expect(book.onEvent(events[12]!)).toBe('gap');
    expect(book.synced).toBe(false);
    expect(book.reading()).toBeNull();
  });

  it('calls a snapshot older than the first buffered event stale', () => {
    const book = new DepthBook(1);
    for (const e of events.slice(10, 15)) book.onEvent(e);
    expect(book.setSnapshot({ ...snapshot, lastUpdateId: events[10]!.U - 2 })).toBe('stale');
    expect(book.synced).toBe(false);
    // Binance's page: the first applied event needs U <= lastUpdateId, so U - 1 is stale too.
    expect(book.setSnapshot({ ...snapshot, lastUpdateId: events[10]!.U - 1 })).toBe('stale');
    expect(book.reading()).toBeNull();
  });

  it('can sync again after a gap with a new snapshot', () => {
    const book = new DepthBook(1);
    for (const e of events.slice(0, 10)) book.onEvent(e);
    book.setSnapshot(snapshot);
    book.onEvent(events[12]!); // gap
    expect(book.onEvent(events[13]!)).toBe('buffered');
    expect(book.setSnapshot({ ...snapshot, lastUpdateId: events[13]!.U })).toBe('synced');
    expect(book.onEvent(events[14]!)).toBe('applied');
  });
});

/** A synced book holding exactly these levels. */
function bookOf(bids: [number, number][], asks: [number, number][], band = 1): DepthBook {
  const book = new DepthBook(band);
  const str = (levels: [number, number][]) => levels.map(([p, q]) => [String(p), String(q)] as [string, string]);
  book.setSnapshot({ lastUpdateId: 100, bids: str(bids), asks: str(asks) });
  return book;
}

describe('DepthBook reading', () => {
  it('measures notional, not quantity, within the band around mid', () => {
    const book = bookOf([[99.5, 2], [98.9, 1000]], [[100.5, 6], [101.2, 1000]]);
    const reading = book.reading()!;
    expect(reading.bidPct).toBeCloseTo(24.8, 1);
    expect(reading.bandPct).toBe(1);
  });

  it('ignores a level outside the band', () => {
    const inside = bookOf([[99.5, 2], [98.9, 1000]], [[100.5, 6], [101.2, 1000]]).reading()!;
    const without = bookOf([[99.5, 2], [98.8, 1]], [[100.5, 6], [101.2, 1]]).reading()!;
    expect(without.bidPct).toBeCloseTo(inside.bidPct, 6);
  });

  it('removes a level whose quantity is "0"', () => {
    const book = bookOf([[99.5, 2], [99.4, 5], [98.9, 1]], [[100.5, 6], [101.2, 1]]);
    // The first event after the snapshot (lastUpdateId 100) must hold 100 in its range.
    expect(book.onEvent({ U: 100, u: 101, pu: 99, b: [['99.4', '0']], a: [] })).toBe('applied');
    expect(book.reading()!.bidPct).toBeCloseTo(24.8, 1);
  });

  it('measures both sides over the shorter distance the book covers', () => {
    // Bids reach only 99.79 (0.21 % below mid 100); asks reach 103.
    const book = bookOf([[99.9, 1], [99.79, 1]], [[100.1, 1], [100.2, 1], [100.3, 50], [103, 50]]);
    const reading = book.reading()!;
    expect(reading.bandPct).toBeCloseTo(0.21, 6);
    const bid = 99.9 + 99.79;
    const ask = 100.1 + 100.2;
    expect(reading.bidPct).toBeCloseTo((bid / (bid + ask)) * 100, 6);
  });

  it('keeps the band to what the snapshot covers when a diff adds a level beyond it', () => {
    // The snapshot reaches 0.2 % on both sides of mid 100.
    const book = bookOf([[99.9, 1], [99.8, 1]], [[100.1, 1], [100.2, 1]]);
    const before = book.reading()!;
    expect(before.bandPct).toBeCloseTo(0.2, 6);
    // Diffs carry every level of the book; between 0.2 % and 0.9 % only the changed ones would be held.
    expect(book.onEvent({ U: 100, u: 101, pu: 99, b: [['99.1', '500']], a: [['100.9', '5']] })).toBe('applied');
    const after = book.reading()!;
    expect(after.bandPct).toBeCloseTo(0.2, 6);
    expect(after.bidPct).toBeCloseTo(before.bidPct, 6);
  });

  it('still applies a diff inside the snapshot range', () => {
    const book = bookOf([[99.9, 1], [99.8, 1]], [[100.1, 1], [100.2, 1]]);
    book.onEvent({ U: 100, u: 101, pu: 99, b: [['99.85', '2']], a: [] });
    const bid = 99.9 + 99.8 + 99.85 * 2;
    const ask = 100.1 + 100.2;
    expect(book.reading()!.bidPct).toBeCloseTo((bid / (bid + ask)) * 100, 6);
    expect(book.reading()!.bandPct).toBeCloseTo(0.2, 6);
  });

  it('keeps the snapshot extent when its deepest level is removed', () => {
    const book = bookOf([[99.9, 1], [99.8, 1]], [[100.1, 1], [100.2, 1]]);
    book.onEvent({ U: 100, u: 101, pu: 99, b: [['99.8', '0']], a: [] });
    expect(book.reading()!.bandPct).toBeCloseTo(0.2, 6);
  });

  it('gives no reading with an empty side', () => {
    expect(bookOf([], [[100.5, 6]]).reading()).toBeNull();
    expect(bookOf([[99.5, 2]], []).reading()).toBeNull();
  });

  it('gives no reading when the best bid is not below the best ask', () => {
    expect(bookOf([[100.5, 2], [99, 1]], [[100.5, 6], [102, 1]]).reading()).toBeNull();
    expect(bookOf([[101, 2], [99, 1]], [[100.5, 6], [102, 1]]).reading()).toBeNull();
  });

  it('gives no reading while unsynced', () => {
    const book = new DepthBook(1);
    book.onEvent({ U: 1, u: 2, pu: 0, b: [['99', '1']], a: [['101', '1']] });
    expect(book.reading()).toBeNull();
  });

  it('is empty and unsynced after reset', () => {
    const book = bookOf([[99.5, 2], [98.9, 1]], [[100.5, 6], [101.2, 1]]);
    book.reset();
    expect(book.synced).toBe(false);
    expect(book.reading()).toBeNull();
  });
});

describe('parseDepthEvent', () => {
  it('reads a recorded event with its symbol id', () => {
    const parsed = parseDepthEvent(events[0]);
    expect(parsed).toMatchObject({ symbolId: '1000PEPEUSDT_PERP', U: events[0]!.U, u: events[0]!.u, pu: events[0]!.pu });
    expect(parsed!.b.length).toBe(events[0]!.b.length);
  });

  it('rejects anything that is not a depth update', () => {
    expect(parseDepthEvent({})).toBeNull();
    expect(parseDepthEvent(null)).toBeNull();
    expect(parseDepthEvent({ ...events[0], e: 'kline' })).toBeNull();
    expect(parseDepthEvent({ ...events[0], U: 'x' })).toBeNull();
    expect(parseDepthEvent({ ...events[0], pu: null })).toBeNull();
    expect(parseDepthEvent({ ...events[0], b: 'x' })).toBeNull();
  });
});
