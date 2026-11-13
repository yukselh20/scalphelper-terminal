import type { ServerMsg } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectBackend } from './socket';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }
  send(text: string) {
    this.sent.push(text);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
  }
}

const latest = () => FakeWebSocket.instances.at(-1)!;

function setup() {
  const messages: ServerMsg[] = [];
  const connection: boolean[] = [];
  const backend = connectBackend({
    url: 'ws://test/ws',
    WebSocketCtor: FakeWebSocket as any,
    retryMs: 1000,
    onMessage: (m) => messages.push(m),
    onConnection: (up) => connection.push(up),
  });
  return { backend, messages, connection };
}

beforeEach(() => {
  FakeWebSocket.instances = [];
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('connectBackend', () => {
  it('connects and passes parsed messages on', () => {
    const { messages, connection } = setup();
    expect(latest().url).toBe('ws://test/ws');
    latest().open();
    latest().receive({ type: 'status', binance: 'up' });
    expect(connection).toEqual([true]);
    expect(messages).toEqual([{ type: 'status', binance: 'up' }]);
  });

  it('ignores frames that are not JSON objects with a type', () => {
    const { messages } = setup();
    latest().open();
    latest().receive('not json');
    latest().receive('null');
    latest().receive({ noType: true });
    expect(messages).toEqual([]);
  });

  it('sends a watch immediately when connected', () => {
    const { backend } = setup();
    latest().open();
    backend.watch('BTCUSDT_PERP', '1h');
    expect(latest().sent.map((s) => JSON.parse(s))).toEqual([{ type: 'view', charts: [{ symbol: 'BTCUSDT_PERP', interval: '1h' }], fast: ['BTCUSDT_PERP'], preload: [] }]);
  });

  it('holds a watch made while disconnected and sends it on open', () => {
    const { backend } = setup();
    backend.watch('ETHUSDT_PERP', '5m');
    expect(latest().sent).toEqual([]);
    latest().open();
    expect(JSON.parse(latest().sent[0]!)).toEqual({ type: 'view', charts: [{ symbol: 'ETHUSDT_PERP', interval: '5m' }], fast: ['ETHUSDT_PERP'], preload: [] });
  });

  it('reconnects after the connection drops and re-sends the current watch', () => {
    const { backend, connection } = setup();
    latest().open();
    backend.watch('BTCUSDT_PERP', '1m');
    backend.watch('BTCUSDT_PERP', '1mo');
    latest().close();
    expect(connection).toEqual([true, false]);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    latest().open();
    expect(connection).toEqual([true, false, true]);
    expect(latest().sent.map((s) => JSON.parse(s))).toEqual([{ type: 'view', charts: [{ symbol: 'BTCUSDT_PERP', interval: '1mo' }], fast: ['BTCUSDT_PERP'], preload: [] }]);
  });

  it('reports down when the first connection attempt fails', () => {
    const { connection } = setup();
    latest().close();
    expect(connection).toEqual([false]);
  });

  it('stops reconnecting after close()', () => {
    const { backend } = setup();
    latest().open();
    backend.close();
    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
