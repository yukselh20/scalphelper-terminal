import { describe, expect, it } from 'vitest';
import { BinanceHttpError, createBinanceRest } from './binanceRest';

function fakeFetch(responses: Array<Response | Error>) {
  const calls: string[] = [];
  const fn = (async (url: string | URL) => {
    calls.push(String(url));
    const next = responses.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), { status: 200, ...init });

describe('createBinanceRest', () => {
  it('builds the URL with query parameters and parses JSON', async () => {
    const { fn, calls } = fakeFetch([json({ openInterest: '10' })]);
    const rest = createBinanceRest({ baseUrl: 'https://fapi.example', fetch: fn });
    await expect(rest.get('/fapi/v1/openInterest', { symbol: 'BTCUSDT', limit: 4 })).resolves.toEqual({ openInterest: '10' });
    expect(calls).toEqual(['https://fapi.example/fapi/v1/openInterest?symbol=BTCUSDT&limit=4']);
  });

  it('reports the used-weight header with the time the request was sent', async () => {
    const { fn } = fakeFetch([json({}, { headers: { 'X-MBX-USED-WEIGHT-1M': '417' } }), json({}), json({}, { status: 429, headers: { 'x-mbx-used-weight-1m': '2400' } })]);
    const seen: [number, number][] = [];
    let clock = 5000;
    const rest = createBinanceRest({ baseUrl: 'https://x', fetch: fn, now: () => clock, onUsedWeight: (used, at) => seen.push([used, at]) });
    await rest.get('/a');
    clock = 6000;
    await rest.get('/futures/data/openInterestHist'); // no header: nothing reported
    await rest.get('/b').catch(() => {});
    expect(seen).toEqual([[417, 5000], [2400, 6000]]);
  });

  it('rejects with the status on HTTP errors', async () => {
    const { fn } = fakeFetch([json({ code: -1121, msg: 'Invalid symbol.' }, { status: 400 })]);
    const rest = createBinanceRest({ baseUrl: 'https://x', fetch: fn });
    const err: any = await rest.get('/p').catch((e) => e);
    expect(err).toBeInstanceOf(BinanceHttpError);
    expect(err.status).toBe(400);
    expect(err.message).toContain('Invalid symbol');
  });

  it.each([429, 418])('pauses later calls after a %i until Retry-After has passed', async (status) => {
    let now = 1_000_000;
    const slept: number[] = [];
    const { fn, calls } = fakeFetch([json({ msg: 'slow down' }, { status, headers: { 'retry-after': '2' } }), json({ ok: true })]);
    const rest = createBinanceRest({
      baseUrl: 'https://x',
      fetch: fn,
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
        now += ms;
      },
    });
    await expect(rest.get('/a')).rejects.toMatchObject({ status });
    expect(rest.pausedUntil()).toBe(1_002_000);
    await expect(rest.get('/b')).resolves.toEqual({ ok: true });
    expect(slept).toEqual([2000]);
    expect(calls).toHaveLength(2);
  });

  it.each([429, 418])('reports a %i with the path and the pause, so it can be logged', async (status) => {
    const { fn } = fakeFetch([json({ msg: 'slow down' }, { status, headers: { 'Retry-After': '7' } }), json({}, { status: 500 })]);
    const seen: [number, string, number][] = [];
    const rest = createBinanceRest({ baseUrl: 'https://x', fetch: fn, now: () => 0, sleep: async () => {}, onBackoff: (s, path, seconds) => seen.push([s, path, seconds]) });
    await expect(rest.get('/fapi/v1/klines')).rejects.toThrow();
    await expect(rest.get('/fapi/v1/ping')).rejects.toThrow(); // other errors are not back-offs
    expect(seen).toEqual([[status, '/fapi/v1/klines', 7]]);
  });

  it('rejects, without throwing synchronously, on a non-JSON body', async () => {
    const { fn } = fakeFetch([new Response('<html>blocked</html>', { status: 200 })]);
    const rest = createBinanceRest({ baseUrl: 'https://x', fetch: fn });
    const promise = rest.get('/p');
    await expect(promise).rejects.toBeInstanceOf(BinanceHttpError);
  });

  it('rejects on network errors', async () => {
    const { fn } = fakeFetch([new Error('ECONNRESET')]);
    const rest = createBinanceRest({ baseUrl: 'https://x', fetch: fn });
    await expect(rest.get('/p')).rejects.toThrow('ECONNRESET');
  });
});
