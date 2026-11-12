import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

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
});
