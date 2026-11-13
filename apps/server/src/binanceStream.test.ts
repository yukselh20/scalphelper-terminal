import { EventEmitter } from 'node:events';
import type { SymbolInfo } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BinanceStream, CONTROL_MIN_GAP_MS, MAX_PARAMS_PER_MESSAGE, klineStreamName } from './binanceStream';
import { MarketStore } from './store';
import { fixture } from './testFixtures';

class FakeSocket extends EventEmitter {
  sent: any[] = [];
  open = false;
  started = false;
  start() {
    this.started = true;
  }
  stop() {}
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
    this.emit('status', 'reconnecting');
    this.emit('close');
  }
}

const sym = (id: string): SymbolInfo => ({ id, exchange: 'binance', base: 'X', quote: 'USDT', priceDecimals: 2, qtyDecimals: 0, fundingIntervalHours: 8, kind: 'crypto' });

function setup() {
  const socket = new FakeSocket();
  const store = new MarketStore();
  store.setSymbols([sym('BTCUSDT_PERP'), sym('ETHUSDT_PERP')]);
  store.takeDirty();
  const stream = new BinanceStream({ socket, store });
  stream.start();
  return { socket, store, stream };
}
const row = (store: MarketStore, id: string) => store.snapshot().find((r) => r.id === id)!;

describe('klineStreamName', () => {
  it('builds the Binance stream name, keeping month and minute apart', () => {
    expect(klineStreamName('BTCUSDT_PERP', '1h')).toBe('btcusdt@kline_1h');
    expect(klineStreamName('BTCUSDT_PERP', '1m')).toBe('btcusdt@kline_1m');
    expect(klineStreamName('BTCUSDT_PERP', '1mo')).toBe('btcusdt@kline_1M');
  });
});

describe('BinanceStream', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('starts the socket', () => {
    expect(setup().socket.started).toBe(true);
  });

  it('feeds ticker and mark price frames into the store', () => {
    const { socket, store } = setup();
    socket.connect();
    const ticker = fixture('ws.ticker.json');
    const mark = fixture('ws.markPrice.json');
    socket.emit('message', ticker);
    socket.emit('message', mark);
    const btc = ticker.data.find((d: any) => d.s === 'BTCUSDT');
    expect(row(store, 'BTCUSDT_PERP').price).toBe(Number(btc.c));
    expect(row(store, 'BTCUSDT_PERP').volUsd).toBe(Number(btc.q));
    expect(row(store, 'ETHUSDT_PERP').nextFundingTime).toBe(mark.data.find((d: any) => d.s === 'ETHUSDT').T);
    expect(store.snapshot()).toHaveLength(2);
  });

  it('subscribes to wanted kline streams and unsubscribes from dropped ones', () => {
    const { socket, stream } = setup();
    socket.connect();
    stream.setKlineStreams(['btcusdt@kline_1m']);
    stream.setKlineStreams(['ethusdt@kline_1h']);
    expect(socket.sent).toHaveLength(1); // the first change goes out at once
    vi.advanceTimersByTime(CONTROL_MIN_GAP_MS * 2);
    expect(socket.sent.map((m) => [m.method, m.params])).toEqual([
      ['SUBSCRIBE', ['btcusdt@kline_1m']],
      ['UNSUBSCRIBE', ['btcusdt@kline_1m']],
      ['SUBSCRIBE', ['ethusdt@kline_1h']],
    ]);
  });

  it('sends nothing when the wanted set did not change', () => {
    const { socket, stream } = setup();
    socket.connect();
    stream.setKlineStreams(['btcusdt@kline_1m']);
    stream.setKlineStreams(['btcusdt@kline_1m']);
    vi.advanceTimersByTime(5000);
    expect(socket.sent).toHaveLength(1);
  });

  it('folds changes made within the gap into one unsubscribe and one subscribe', () => {
    const { socket, stream } = setup();
    socket.connect();
    stream.setKlineStreams(['a@kline_1m', 'b@kline_1m']);
    for (let i = 0; i < 10; i++) stream.setKlineStreams([`c${i}@kline_1m`, 'b@kline_1m']);
    stream.setKlineStreams(['b@kline_1m', 'd@kline_1m', 'e@kline_1m']);
    vi.advanceTimersByTime(5000);
    expect(socket.sent.map((m) => [m.method, m.params])).toEqual([
      ['SUBSCRIBE', ['a@kline_1m', 'b@kline_1m']],
      ['UNSUBSCRIBE', ['a@kline_1m']],
      ['SUBSCRIBE', ['d@kline_1m', 'e@kline_1m']],
    ]);
  });

  it('sends nothing for a stream added and removed within the gap', () => {
    const { socket, stream } = setup();
    socket.connect();
    stream.setKlineStreams(['a@kline_1m']);
    stream.setKlineStreams(['a@kline_1m', 'x@kline_1m']);
    stream.setKlineStreams(['a@kline_1m']);
    vi.advanceTimersByTime(5000);
    expect(socket.sent).toHaveLength(1);
  });

  it('never sends control messages closer together than the gap (Binance allows 10 per second)', () => {
    const { socket, stream } = setup();
    socket.connect();
    const sentAt: number[] = [];
    const send = socket.send.bind(socket);
    socket.send = (payload: unknown) => {
      sentAt.push(Date.now());
      return send(payload);
    };
    for (let i = 0; i < 40; i++) {
      stream.setKlineStreams([`s${i}@kline_1m`]);
      vi.advanceTimersByTime(30);
    }
    vi.advanceTimersByTime(5000);
    expect(sentAt.length).toBeGreaterThan(2);
    for (let i = 1; i < sentAt.length; i++) expect(sentAt[i]! - sentAt[i - 1]!).toBeGreaterThanOrEqual(CONTROL_MIN_GAP_MS);
    expect(socket.sent.at(-1)).toMatchObject({ method: 'SUBSCRIBE', params: ['s39@kline_1m'] });
  });

  it('splits a large change into several messages', () => {
    const { socket, stream } = setup();
    socket.connect();
    const many = Array.from({ length: 450 }, (_, i) => `s${i}@kline_1m`);
    stream.setKlineStreams(many);
    vi.advanceTimersByTime(5000);
    expect(socket.sent.map((m) => m.params.length)).toEqual([MAX_PARAMS_PER_MESSAGE, MAX_PARAMS_PER_MESSAGE, 50]);
    expect(socket.sent.flatMap((m) => m.params)).toEqual(many);
  });

  it('tells listeners about every reconnect, but not the first connection', () => {
    const { socket, stream } = setup();
    let reconnects = 0;
    stream.onReconnect(() => reconnects++);
    socket.connect();
    expect(reconnects).toBe(0);
    socket.drop();
    socket.connect();
    socket.drop();
    socket.connect();
    expect(reconnects).toBe(2);
  });

  it('drops a pending change when the connection is lost and resubscribes in full on reconnect', () => {
    const { socket, stream } = setup();
    socket.connect();
    stream.setKlineStreams(['a@kline_1m']);
    stream.setKlineStreams(['b@kline_1m']);
    socket.drop();
    vi.advanceTimersByTime(5000);
    expect(socket.sent).toHaveLength(1);
    socket.connect();
    vi.advanceTimersByTime(5000);
    expect(socket.sent.slice(1).map((m) => [m.method, m.params])).toEqual([['SUBSCRIBE', ['b@kline_1m']]]);
  });

  it('resubscribes after a reconnect, including streams requested while disconnected', () => {
    const { socket, stream } = setup();
    stream.setKlineStreams(['btcusdt@kline_1m']);
    expect(socket.sent).toHaveLength(0);
    socket.connect();
    expect(socket.sent.at(-1)).toMatchObject({ method: 'SUBSCRIBE', params: ['btcusdt@kline_1m'] });
    socket.drop();
    socket.connect();
    expect(socket.sent.filter((m) => m.method === 'SUBSCRIBE')).toHaveLength(2);
  });

  it('emits kline updates and connection status', () => {
    const { socket, stream } = setup();
    const klines: any[] = [];
    const statuses: string[] = [];
    stream.onKline((k) => klines.push(k));
    stream.onStatus((s) => statuses.push(s));
    expect(stream.status()).toBe('reconnecting');
    socket.connect();
    socket.emit('message', fixture('ws.kline.json'));
    socket.drop();
    expect(klines).toHaveLength(1);
    expect(klines[0]).toMatchObject({ symbolId: 'BTCUSDT_PERP', interval: '1m' });
    expect(statuses).toEqual(['up', 'reconnecting']);
    expect(stream.status()).toBe('reconnecting');
  });

  it('ignores subscription acknowledgements and unknown frames', () => {
    const { socket, store } = setup();
    socket.connect();
    expect(() => {
      socket.emit('message', { result: null, id: 1 });
      socket.emit('message', { stream: 'something@else', data: { a: 1 } });
      socket.emit('message', null);
      socket.emit('message', { stream: '!ticker@arr', data: 'garbage' });
    }).not.toThrow();
    expect(store.takeDirty()).toEqual([]);
  });
});
