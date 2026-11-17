import type { DepthReading } from '@scalphelper/shared';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DepthSnapshot } from './depthBook';
import { DEPTH_DWELL_MS, DepthFeed } from './depthFeed';

class FakeSocket extends EventEmitter {
  sent: any[] = [];
  open = false;
  started = 0;
  stopped = 0;
  start() {
    this.started++;
  }
  stop() {
    this.stopped++;
    this.open = false;
  }
  send(payload: unknown) {
    if (!this.open) return false;
    this.sent.push(payload);
    return true;
  }
  connect() {
    this.open = true;
    this.emit('status', 'up');
    this.emit('open');
  }
  drop() {
    this.open = false;
    this.emit('close');
  }
  /** One depth event for `binanceSymbol`. */
  event(binanceSymbol: string, U: number, u: number, pu: number, b: [string, string][] = [], a: [string, string][] = []) {
    this.emit('message', { stream: `${binanceSymbol.toLowerCase()}@depth@500ms`, data: { e: 'depthUpdate', s: binanceSymbol, U, u, pu, b, a } });
  }
}

/** A book with mid 100 that reaches past ±1 % on both sides: bids 99.5 × 2, asks 100.5 × 6 inside the band. */
const BOOK: DepthSnapshot = {
  lastUpdateId: 100,
  bids: [['99.5', '2'], ['98', '1']],
  asks: [['100.5', '6'], ['102', '1']],
};

function setup() {
  const socket = new FakeSocket();
  const requests: { id: string; wanted: () => boolean; resolve: (s: DepthSnapshot) => void; reject: (e: Error) => void }[] = [];
  const feed = new DepthFeed({
    socket,
    snapshot: (id, wanted) => new Promise<DepthSnapshot>((resolve, reject) => requests.push({ id, wanted, resolve, reject })),
    bandPct: 1,
  });
  const readings: [string, DepthReading][] = [];
  feed.onReading((id, reading) => readings.push([id, reading]));
  return { socket, feed, requests, readings };
}

const flush = () => vi.advanceTimersByTimeAsync(0);
/** Past the wait a new coin has before its first snapshot. */
const dwell = () => vi.advanceTimersByTimeAsync(DEPTH_DWELL_MS);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 10, 17, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

/** Coin A subscribed, its snapshot answered and joined by an event: one reading a second from now on. */
async function synced() {
  const s = setup();
  s.feed.setCoins(['AUSDT_PERP']);
  s.socket.connect();
  await dwell();
  s.socket.event('AUSDT', 90, 95, 89);
  s.requests[0]!.resolve(BOOK);
  await flush();
  s.socket.event('AUSDT', 99, 101, 95);
  return s;
}

describe('DepthFeed', () => {
  it('starts the socket for the first coin and subscribes it once open', () => {
    const { socket, feed } = setup();
    feed.setCoins(['AUSDT_PERP']);
    expect(socket.started).toBe(1);
    socket.connect();
    expect(socket.sent).toEqual([{ method: 'SUBSCRIBE', params: ['ausdt@depth@500ms'], id: expect.any(Number) }]);
  });

  it('asks for a snapshot once subscribed and stayed 2 s, and emits nothing before it is answered', async () => {
    const { socket, feed, requests, readings } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    await dwell();
    expect(requests.map((r) => r.id)).toEqual(['AUSDT_PERP']);
    socket.event('AUSDT', 90, 95, 89);
    await vi.advanceTimersByTimeAsync(5000);
    expect(readings).toEqual([]);
  });

  it('asks for no snapshot before a new coin has stayed 2 s: a coin stepped past costs no weight', async () => {
    const { socket, feed, requests } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    expect(socket.sent.flatMap((m) => m.params)).toEqual(['ausdt@depth@500ms']);
    await vi.advanceTimersByTimeAsync(1000);
    feed.setCoins(['BUSDT_PERP']);
    await vi.advanceTimersByTimeAsync(DEPTH_DWELL_MS - 1);
    expect(requests).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(requests.map((r) => r.id)).toEqual(['BUSDT_PERP']);
  });

  it('counts the 2 s from when the coin was added, not from when the socket opened', async () => {
    const { socket, feed, requests } = setup();
    feed.setCoins(['AUSDT_PERP']);
    await vi.advanceTimersByTimeAsync(5000);
    socket.connect();
    expect(requests.map((r) => r.id)).toEqual(['AUSDT_PERP']);
  });

  it('tells the snapshot request whether it is still wanted, so a queued one for a coin left is never sent', async () => {
    const { socket, feed, requests } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    await dwell();
    expect(requests[0]!.wanted()).toBe(true);
    feed.setCoins(['BUSDT_PERP']);
    expect(requests[0]!.wanted()).toBe(false);
  });

  it('a snapshot request asked before a gap is no longer wanted: its answer would be thrown away', async () => {
    const { socket, requests } = await synced();
    await vi.advanceTimersByTimeAsync(15_000);
    socket.event('AUSDT', 200, 210, 150); // gap: request 1
    expect(requests[1]!.wanted()).toBe(true);
    socket.drop();
    expect(requests[1]!.wanted()).toBe(false);
  });

  it('emits one reading a second after sync, with the mean of the readings so far', async () => {
    const { readings, socket } = await synced();
    await vi.advanceTimersByTimeAsync(1000);
    expect(readings).toHaveLength(1);
    expect(readings[0]![0]).toBe('AUSDT_PERP');
    expect(readings[0]![1]).toMatchObject({ bidPct: 24.81, avgBidPct: 24.81, bandPct: 1 });
    // Asks inside the band shrink to 100.5 × 2: bids are now 49.75 %.
    socket.event('AUSDT', 102, 103, 101, [], [['100.5', '2']]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(readings).toHaveLength(2);
    expect(readings[1]![1].bidPct).toBe(49.75);
    expect(readings[1]![1].avgBidPct).toBe(37.28);
    expect(readings[1]![1].t).toBe(Date.now());
  });

  it('averages the last 60 readings only', async () => {
    const { readings, socket } = await synced();
    await vi.advanceTimersByTimeAsync(60_000);
    socket.event('AUSDT', 102, 103, 101, [], [['100.5', '2']]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(readings.at(-1)![1].avgBidPct).toBe(49.75);
  });

  it('switching coins unsubscribes the old one and never emits for it again', async () => {
    const { socket, feed, requests, readings } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    await dwell();
    feed.setCoins(['BUSDT_PERP']);
    expect(socket.sent.slice(1).map((m) => [m.method, m.params])).toEqual([
      ['UNSUBSCRIBE', ['ausdt@depth@500ms']],
      ['SUBSCRIBE', ['busdt@depth@500ms']],
    ]);
    // A's snapshot answers after the switch.
    socket.event('AUSDT', 90, 95, 89);
    requests[0]!.resolve(BOOK);
    await flush();
    socket.event('AUSDT', 99, 101, 95);
    await vi.advanceTimersByTimeAsync(3000);
    expect(readings.filter(([id]) => id === 'AUSDT_PERP')).toEqual([]);
    expect(requests.map((r) => r.id)).toEqual(['AUSDT_PERP', 'BUSDT_PERP']);
  });

  it('stops the socket when no coin is wanted', () => {
    const { socket, feed } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    feed.setCoins([]);
    expect(socket.stopped).toBe(1);
  });

  it('asks for a new snapshot on a gap, and at most once per 10 s', async () => {
    const { socket, requests, readings } = await synced();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(requests).toHaveLength(1);
    socket.event('AUSDT', 200, 210, 150); // gap
    expect(requests).toHaveLength(2);
    requests[1]!.resolve({ ...BOOK, lastUpdateId: 300 });
    await flush();
    socket.event('AUSDT', 299, 301, 210);
    await vi.advanceTimersByTimeAsync(3000);
    const before = readings.length;
    expect(before).toBeGreaterThan(0);
    socket.event('AUSDT', 400, 410, 350); // a second gap, 3 s after the first
    expect(requests).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(requests).toHaveLength(2);
    expect(readings.length).toBe(before);
    await vi.advanceTimersByTimeAsync(2000);
    expect(requests).toHaveLength(3);
  });

  it('retries a failed snapshot after 10 s', async () => {
    const { socket, feed, requests } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    await dwell();
    requests[0]!.reject(new Error('limit'));
    await flush();
    await vi.advanceTimersByTimeAsync(9000);
    expect(requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests).toHaveLength(2);
  });

  it('serves at most two coins', () => {
    const { socket, feed } = setup();
    feed.setCoins(['AUSDT_PERP', 'BUSDT_PERP', 'CUSDT_PERP']);
    socket.connect();
    expect(socket.sent.flatMap((m) => m.params)).toEqual(['ausdt@depth@500ms', 'busdt@depth@500ms']);
  });

  it('a reconnect during sync resets the book and emits nothing until the next snapshot', async () => {
    const { socket, requests, readings } = await synced();
    await vi.advanceTimersByTimeAsync(12_000);
    const before = readings.length;
    socket.drop();
    socket.connect();
    expect(socket.sent.at(-1)).toMatchObject({ method: 'SUBSCRIBE', params: ['ausdt@depth@500ms'] });
    expect(requests).toHaveLength(2);
    socket.event('AUSDT', 500, 510, 499);
    await vi.advanceTimersByTimeAsync(5000);
    expect(readings.length).toBe(before);
    requests[1]!.resolve({ ...BOOK, lastUpdateId: 505 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(readings.length).toBe(before + 1);
  });

  it('stops emitting as soon as the socket closes, and resyncs after the reconnect', async () => {
    const { socket, requests, readings } = await synced();
    await vi.advanceTimersByTimeAsync(12_000);
    const before = readings.length;
    expect(before).toBeGreaterThan(0);
    socket.drop();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(readings.length).toBe(before);
    socket.connect();
    expect(requests).toHaveLength(2);
    socket.event('AUSDT', 500, 510, 499);
    requests[1]!.resolve({ ...BOOK, lastUpdateId: 505 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(readings.length).toBe(before + 1);
  });

  it('does not use a snapshot that answers while the socket is closed', async () => {
    const { socket, feed, requests, readings } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    await dwell();
    socket.event('AUSDT', 90, 95, 89);
    socket.drop();
    requests[0]!.resolve(BOOK);
    await vi.advanceTimersByTimeAsync(5000);
    expect(readings).toEqual([]);
  });

  it('ignores a snapshot asked before a reconnect that answers after it', async () => {
    const { socket, feed, requests, readings } = setup();
    feed.setCoins(['AUSDT_PERP']);
    socket.connect();
    await dwell();
    socket.drop();
    socket.connect(); // within 10 s: the new snapshot waits
    expect(requests).toHaveLength(1);
    socket.event('AUSDT', 99, 101, 98);
    requests[0]!.resolve(BOOK);
    await vi.advanceTimersByTimeAsync(5000);
    expect(readings).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(requests).toHaveLength(2);
  });

  it('stop ends the timer and the socket', async () => {
    const { feed, socket, readings } = await synced();
    feed.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(readings).toEqual([]);
    expect(socket.stopped).toBe(1);
  });
});
