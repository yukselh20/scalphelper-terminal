import { createServer, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { ReconnectingSocket } from './reconnectingSocket';

let server: WebSocketServer;
let url: string;
let connections: ServerSocket[];
let socket: ReconnectingSocket | undefined;

beforeEach(async () => {
  connections = [];
  server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  server.on('connection', (c) => connections.push(c));
  await new Promise((r) => server.once('listening', r));
  url = `ws://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterEach(async () => {
  socket?.stop();
  socket = undefined;
  for (const c of connections) c.terminate();
  await new Promise((r) => server.close(r));
});

const once = (emitter: ReconnectingSocket, event: string) => new Promise<any>((r) => emitter.once(event, r));
const waitFor = async (check: () => boolean, ms = 2000) => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const fast = { backoffMinMs: 10, backoffMaxMs: 80, staleMs: 60_000, maxAgeMs: 60_000 };

describe('ReconnectingSocket', () => {
  it('delivers parsed JSON messages', async () => {
    socket = new ReconnectingSocket({ url, ...fast });
    socket.start();
    await once(socket, 'open');
    const message = once(socket, 'message');
    connections[0]!.send(JSON.stringify({ hello: 1 }));
    await expect(message).resolves.toEqual({ hello: 1 });
  });

  it('reconnects after the server drops the connection and reports status', async () => {
    socket = new ReconnectingSocket({ url, ...fast });
    const statuses: string[] = [];
    let opens = 0;
    socket.on('status', (s) => statuses.push(s));
    socket.on('open', () => opens++);
    socket.start();
    await waitFor(() => opens === 1);
    connections[0]!.close();
    await waitFor(() => opens === 2);
    expect(connections).toHaveLength(2);
    expect(statuses).toEqual(['up', 'reconnecting', 'up']);
  });

  it('lets the owner resubscribe on every open', async () => {
    socket = new ReconnectingSocket({ url, ...fast });
    const received: string[] = [];
    server.on('connection', (c) => c.on('message', (m) => received.push(m.toString())));
    socket.on('open', () => socket!.send({ method: 'SUBSCRIBE', params: ['btcusdt@kline_1m'] }));
    socket.start();
    await waitFor(() => received.length === 1);
    connections[0]!.terminate();
    await waitFor(() => received.length === 2);
    expect(JSON.parse(received[1]!)).toEqual({ method: 'SUBSCRIBE', params: ['btcusdt@kline_1m'] });
  });

  it('backs off further on each failed attempt and resets after a successful open', async () => {
    const delays: number[] = [];
    await new Promise((r) => server.close(r)); // nothing is listening now
    socket = new ReconnectingSocket({ url, ...fast, jitter: () => 1, onRetryScheduled: (ms) => delays.push(ms) });
    socket.start();
    await waitFor(() => delays.length >= 5);
    expect(delays.slice(0, 5)).toEqual([10, 20, 40, 80, 80]);

    const port = Number(new URL(url).port);
    server = new WebSocketServer({ host: '127.0.0.1', port });
    server.on('connection', (c) => connections.push(c));
    await once(socket, 'open');
    delays.length = 0;
    connections.at(-1)!.close();
    await waitFor(() => delays.length >= 1);
    expect(delays[0]).toBe(10);
  });

  it('reconnects on its own before the connection reaches its maximum age', async () => {
    socket = new ReconnectingSocket({ url, ...fast, maxAgeMs: 120 });
    let opens = 0;
    socket.on('open', () => opens++);
    socket.start();
    await waitFor(() => opens === 2);
    expect(connections).toHaveLength(2);
  });

  it('reconnects when no message arrives for too long', async () => {
    socket = new ReconnectingSocket({ url, ...fast, staleMs: 100 });
    let opens = 0;
    socket.on('open', () => opens++);
    socket.start();
    await waitFor(() => opens === 2);
    expect(connections).toHaveLength(2);
  });

  it('gives up on a handshake that never completes and tries again', async () => {
    // A TCP server that accepts connections but never answers the WebSocket upgrade, like a stalled proxy.
    const sockets: Socket[] = [];
    const silent = createServer((s) => sockets.push(s));
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    const port = (silent.address() as { port: number }).port;
    socket = new ReconnectingSocket({ url: `ws://127.0.0.1:${port}`, ...fast, handshakeTimeoutMs: 80 });
    socket.start();
    try {
      await waitFor(() => sockets.length >= 3, 3000);
    } finally {
      socket.stop();
      for (const s of sockets) s.destroy();
      await new Promise((r) => silent.close(r));
    }
    expect(sockets.length).toBeGreaterThanOrEqual(3);
  });

  it('stops reconnecting after stop() and refuses to send while disconnected', async () => {
    socket = new ReconnectingSocket({ url, ...fast });
    socket.start();
    await once(socket, 'open');
    expect(socket.send({ a: 1 })).toBe(true);
    socket.stop();
    await new Promise((r) => setTimeout(r, 120));
    expect(connections).toHaveLength(1);
    expect(socket.send({ a: 1 })).toBe(false);
  });

  it('ignores frames that are not JSON', async () => {
    socket = new ReconnectingSocket({ url, ...fast });
    socket.start();
    await once(socket, 'open');
    const message = once(socket, 'message');
    connections[0]!.send('not json');
    connections[0]!.send(JSON.stringify({ ok: true }));
    await expect(message).resolves.toEqual({ ok: true });
  });
});
