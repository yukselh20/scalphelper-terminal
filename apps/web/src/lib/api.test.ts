import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api, apiSend, apiTimed } from './api';

const respond = (body: string, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
afterEach(() => vi.unstubAllGlobals());

describe('api', () => {
  it('returns the parsed JSON body', async () => {
    respond('[{"t":1}]');
    await expect(api('/api/v1/candles')).resolves.toEqual([{ t: 1 }]);
  });

  it('uses the error message the backend sent', async () => {
    respond('{"error":"Unknown symbol: NOPE"}', 400);
    await expect(api('/x')).rejects.toThrow('Unknown symbol: NOPE');
  });

  it('says the backend is offline when the request cannot be made', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(api('/x')).rejects.toThrow('Backend offline');
  });

  it.each([500, 502, 504])('says the backend is offline when the dev proxy answers %i with no JSON', async (status) => {
    respond('', status);
    await expect(api('/x')).rejects.toThrow('Backend offline');
  });

  it('does not show a bare HTTP status for an unexpected error page', async () => {
    respond('<html>Not found</html>', 404);
    const err = (await api('/x').catch((e: unknown) => e)) as Error;
    expect(err.message).toBe('The backend answered with an unexpected error (404)');
  });

  it('passes an abort through unchanged', async () => {
    const abort = new DOMException('aborted', 'AbortError');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(abort)));
    await expect(api('/x')).rejects.toBe(abort);
  });

  it('rejects a successful response that is not JSON', async () => {
    respond('<html></html>');
    await expect(api('/x')).rejects.toThrow('unreadable');
  });

  it('reads from Server-Timing whether the backend had the answer cached', async () => {
    const answer = (header?: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response('[1]', { headers: header ? { 'Server-Timing': header } : {} })));
    answer('cache;desc=hit, upstream;dur=0');
    await expect(apiTimed('/x')).resolves.toEqual({ body: [1], cache: 'hit' });
    answer('cache;desc=miss, upstream;dur=212');
    expect((await apiTimed('/x')).cache).toBe('miss');
    answer('cache;desc=stale, upstream;dur=0');
    expect((await apiTimed('/x')).cache).toBe('stale');
    answer();
    expect((await apiTimed('/x')).cache).toBeNull();
    answer('cache;desc=banana');
    expect((await apiTimed('/x')).cache).toBeNull();
  });

  it('carries the status and the retry time of an error answer', async () => {
    respond('{"error":"OI history waiting for Binance limit","retryInMs":42000}', 503);
    const err = (await api('/x').catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect([err.message, err.status, err.retryInMs]).toEqual(['OI history waiting for Binance limit', 503, 42000]);
    respond('{"error":"Unknown symbol"}', 400);
    expect(((await api('/x').catch((e: unknown) => e)) as ApiError).retryInMs).toBeUndefined();
  });
});

describe('apiSend', () => {
  it('sends JSON with the method and keep-alive flag, and returns status and body without throwing on 4xx', async () => {
    const fetch = vi.fn(async () => new Response('{"error":"rev: stale"}', { status: 409 }));
    vi.stubGlobal('fetch', fetch);
    await expect(apiSend('PUT', '/api/v1/workspace', '{"rev":1}', true)).resolves.toEqual({ status: 409, body: { error: 'rev: stale' } });
    expect(fetch).toHaveBeenCalledWith('/api/v1/workspace', { method: 'PUT', body: '{"rev":1}', keepalive: true, headers: { 'content-type': 'application/json' } });
  });

  it('sends a GET without a body, and gives null for a body that is not JSON', async () => {
    const fetch = vi.fn(async () => new Response('', { status: 502 }));
    vi.stubGlobal('fetch', fetch);
    await expect(apiSend('GET', '/api/v1/workspace')).resolves.toEqual({ status: 502, body: null });
    expect(fetch).toHaveBeenCalledWith('/api/v1/workspace', { method: 'GET' });
  });

  it('rejects when the backend cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    await expect(apiSend('GET', '/api/v1/workspace')).rejects.toThrow('Backend offline');
  });
});
