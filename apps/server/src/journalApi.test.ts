import type { ServerMsg } from '@scalphelper/shared';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { buildApp, type ApiDeps } from './api';
import type { JournalAnswer } from './journalTracker';

const ORIGIN = 'http://127.0.0.1:5173';
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

function setup() {
  const state = { calls: [] as unknown[][], answer: { status: 200, trade: { id: 'trade-0001' } } as unknown as JournalAnswer, changed: (_rev: number) => {} };
  const call = (name: string) => async (...args: unknown[]) => {
    state.calls.push([name, ...args]);
    return state.answer;
  };
  const nothing = { setCoins() {}, onReading() {}, onPrice() {}, current() {}, want() {}, onRecord() {}, table: () => [] };
  const deps = {
    symbols: { all: () => [], has: () => false },
    store: { snapshot: () => [], takeRemoved: () => [], takeDirty: () => [] },
    cache: { setPinned() {} },
    poller: { setFast() {}, onFastOi() {} },
    stream: { onKline() {}, onStatus() {}, status: () => 'up' },
    depth: nothing,
    spot: nothing,
    fundamentals: nothing,
    alerts: { store: { onChange() {}, ackSeq: () => 0 }, history: { missed: () => [] } },
    journal: {
      store: { trades: () => [{ id: 'trade-0001' }], rev: () => 3, notices: () => ['note'], onChange: (cb: (rev: number) => void) => (state.changed = cb) },
      now: () => 1234,
      tracker: { log: call('log'), close: call('close'), voidTrade: call('void'), moveStop: call('stop') },
    },
    flushMs: 0,
    allowedOrigins: [ORIGIN],
    ownHosts: ['127.0.0.1', 'localhost'],
  } as unknown as ApiDeps;
  const app = buildApp(deps);
  cleanup.push(() => app.close());
  const send = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { host: '127.0.0.1:8787', origin: ORIGIN, ...headers }, ...(payload ? { payload } : {}) });
  return { app, state, send };
}

describe('journal API', () => {
  it('reads the trades with the revision and notices', async () => {
    const { send } = setup();
    expect((await send('GET', '/api/v1/journal')).json()).toEqual({ rev: 3, now: 1234, trades: [{ id: 'trade-0001' }], notices: ['note'] });
  });

  it('logs, closes and voids', async () => {
    const { send, state } = setup();
    expect((await send('POST', '/api/v1/journal', { id: 'trade-0001' })).json()).toEqual({ id: 'trade-0001' });
    await send('POST', '/api/v1/journal/trade-0001/close', {});
    await send('POST', '/api/v1/journal/trade-0001/void', { reason: 'wrong coin' });
    expect(state.calls).toEqual([['log', { id: 'trade-0001' }], ['close', 'trade-0001'], ['void', 'trade-0001', 'wrong coin']]);
  });

  it('moves a stop: only the new stop is taken from the browser', async () => {
    const { send, state } = setup();
    expect((await send('POST', '/api/v1/journal/trade-0001/stop', { stop: 99, t: 5, from: 1 })).json()).toEqual({ id: 'trade-0001' });
    await send('POST', '/api/v1/journal/trade-0001/stop', {});
    expect(state.calls).toEqual([['stop', 'trade-0001', 99], ['stop', 'trade-0001', undefined]]);
  });

  it('passes a refusal on with its status and sentence', async () => {
    const { send, state } = setup();
    state.answer = { status: 409, error: 'still open' };
    const reply = await send('POST', '/api/v1/journal', {});
    expect([reply.statusCode, reply.json()]).toEqual([409, { error: 'still open' }]);
  });

  it('takes JSON from allowed pages only', async () => {
    const { app, send, state } = setup();
    expect((await send('POST', '/api/v1/journal', {}, { origin: 'http://evil.example' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/v1/journal', headers: { host: '127.0.0.1:8787', origin: ORIGIN, 'content-type': 'text/plain' }, payload: '{}' })).statusCode).toBe(415);
    expect(state.calls).toEqual([]);
  });

  it('has no way to change or delete a trade', async () => {
    const { send } = setup();
    for (const method of ['PUT', 'PATCH', 'DELETE'] as const) expect((await send(method, '/api/v1/journal/trade-0001')).statusCode).toBe(404);
  });

  it('tells every window when the journal changed', async () => {
    const { app, state } = setup();
    await app.listen({ host: '127.0.0.1', port: 0 });
    const client = new WebSocket(`ws://127.0.0.1:${(app.server.address() as { port: number }).port}/ws`, { origin: ORIGIN });
    cleanup.push(() => client.terminate());
    const got = new Promise<ServerMsg>((resolve) =>
      client.on('message', (raw) => {
        const message = JSON.parse(raw.toString()) as ServerMsg;
        if (message.type === 'watchlist') state.changed(4);
        if (message.type === 'journal') resolve(message);
      }),
    );
    expect(await got).toEqual({ type: 'journal', rev: 4 });
  });
});
