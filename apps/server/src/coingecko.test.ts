import { describe, expect, it } from 'vitest';
import { CoinGeckoError, createCoinGecko, type CgUsage } from './coingecko';

const KEY = 'SECRET123';

function setup(options: { apiKey?: string; used?: number; cap?: number; month?: string } = {}) {
  const state = {
    now: Date.UTC(2026, 10, 17, 12),
    calls: [] as { url: string; headers: Record<string, string>; at: number }[],
    slept: [] as number[],
    usage: [] as CgUsage[],
    logs: [] as string[],
    answer: (): Response => new Response(JSON.stringify([{ id: 'bitcoin' }]), { status: 200 }),
  };
  const cg = createCoinGecko({
    fetch: (async (url: string, init?: { headers?: Record<string, string> }) => {
      state.calls.push({ url: String(url), headers: { ...(init?.headers ?? {}) }, at: state.now });
      return state.answer();
    }) as unknown as typeof fetch,
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    monthlyCap: options.cap ?? 100,
    usage: { month: options.month ?? '2026-11', used: options.used ?? 0 },
    onUsage: (u) => state.usage.push({ ...u }),
    now: () => state.now,
    sleep: async (ms) => {
      state.slept.push(ms);
      state.now += ms;
    },
    log: (m) => state.logs.push(m),
  });
  return { cg, state };
}

const headerKey = (headers: Record<string, string>) => Object.entries(headers).find(([k]) => k.toLowerCase() === 'x-cg-demo-api-key')?.[1];

describe('CoinGecko client', () => {
  it('sends the key only as the demo header, never in the URL', async () => {
    const { cg, state } = setup({ apiKey: KEY });
    await cg.get('/coins/markets', { vs_currency: 'usd', ids: 'bitcoin' });
    expect(state.calls[0]!.url).toBe('https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=bitcoin');
    expect(headerKey(state.calls[0]!.headers)).toBe(KEY);
    expect(state.calls[0]!.url).not.toContain(KEY);
  });

  it('sends no key header without a key', async () => {
    const { cg, state } = setup();
    await cg.get('/coins/markets', { vs_currency: 'usd' });
    expect(headerKey(state.calls[0]!.headers)).toBeUndefined();
  });

  it('starts calls at least 6 s apart', async () => {
    const { cg, state } = setup();
    await Promise.all([cg.get('/a', {}), cg.get('/b', {}), cg.get('/c', {})]);
    expect(state.calls.map((c) => c.at - state.calls[0]!.at)).toEqual([0, 6000, 12000]);
  });

  it('counts every call CoinGecko answered, errors included, and hands the count over', async () => {
    const { cg, state } = setup({ used: 5 });
    await cg.get('/a', {});
    state.answer = () => new Response('{}', { status: 500 });
    await cg.get('/b', {}).catch(() => {});
    expect(state.usage.at(-1)).toEqual({ month: '2026-11', used: 7 });
    expect(cg.used()).toEqual({ used: 7, cap: 100 });
  });

  it('does not count a call that never reached CoinGecko', async () => {
    const { cg, state } = setup({ used: 5 });
    state.answer = () => {
      throw new TypeError('fetch failed');
    };
    await cg.get('/a', {}).catch(() => {});
    await cg.get('/b', {}).catch(() => {});
    expect(cg.used()).toEqual({ used: 5, cap: 100 });
    expect(state.usage).toEqual([]);
    // The 6 s gap between starts still holds after a failed call.
    expect(state.calls[1]!.at - state.calls[0]!.at).toBe(6000);
  });

  it('counts both calls when a refused key is retried without it', async () => {
    const { cg, state } = setup({ apiKey: KEY, used: 5 });
    let first = true;
    state.answer = () => {
      if (!first) return new Response('[]', { status: 200 });
      first = false;
      return new Response('{}', { status: 401 });
    };
    await cg.get('/a', {});
    expect(cg.used()).toEqual({ used: 7, cap: 100 });
  });

  it('starts counting again in a new month', async () => {
    const { cg, state } = setup({ used: 99, month: '2026-10' });
    await cg.get('/a', {});
    expect(state.usage.at(-1)).toEqual({ month: '2026-11', used: 1 });
  });

  it('refuses to call at the monthly cap', async () => {
    const { cg, state } = setup({ used: 100 });
    const error = await cg.get('/a', {}).catch((e: unknown) => e) as CoinGeckoError;
    expect(error).toBeInstanceOf(CoinGeckoError);
    expect(error.status).toBe(0);
    expect(error.message).toBe('monthly cap reached');
    expect(state.calls).toHaveLength(0);
  });

  it('waits at least 60 s after a 429, whatever Retry-After says', async () => {
    const { cg, state } = setup();
    state.answer = () => new Response('{}', { status: 429, headers: { 'Retry-After': '5' } });
    const error = await cg.get('/a', {}).catch((e: unknown) => e) as CoinGeckoError;
    expect(error).toBeInstanceOf(CoinGeckoError);
    expect(error.status).toBe(429);
    state.answer = () => new Response('[]', { status: 200 });
    await cg.get('/b', {});
    expect(state.calls[1]!.at - state.calls[0]!.at).toBeGreaterThanOrEqual(60_000);
  });

  it('drops a refused key once, says so once, and retries without it', async () => {
    const { cg, state } = setup({ apiKey: KEY });
    let first = true;
    state.answer = () => {
      if (first) {
        first = false;
        return new Response('{"error":"bad key"}', { status: 401 });
      }
      return new Response('[]', { status: 200 });
    };
    expect(await cg.get('/a', {})).toEqual([]);
    expect(state.calls).toHaveLength(2);
    expect(headerKey(state.calls[1]!.headers)).toBeUndefined();
    await cg.get('/b', {});
    expect(headerKey(state.calls[2]!.headers)).toBeUndefined();
    expect(state.logs).toEqual(['CoinGecko refused the API key; continuing without a key.']);
  });

  it('names the status and the path, without the query, in its errors', async () => {
    const { cg, state } = setup();
    state.answer = () => new Response('{}', { status: 500 });
    const error = await cg.get('/coins/markets', { ids: 'bitcoin' }).catch((e: unknown) => e) as CoinGeckoError;
    expect(error.status).toBe(500);
    expect(error.message).toContain('500');
    expect(error.message).toContain('/coins/markets');
    expect(error.message).not.toContain('bitcoin');
  });

  it('never puts the key in a log line or an error (401, 500, network error)', async () => {
    const { cg, state } = setup({ apiKey: KEY });
    const errors: unknown[] = [];
    let step = 0;
    state.answer = () => {
      step++;
      if (step === 1) return new Response(`{"error":"key ${KEY} refused"}`, { status: 401 });
      if (step === 2) return new Response(`{"error":"server ${KEY}"}`, { status: 500 });
      throw new TypeError(`fetch failed ${KEY}`);
    };
    await cg.get('/a', {}).catch((e) => errors.push(e));
    await cg.get('/b', {}).catch((e) => errors.push(e));
    expect(errors).toHaveLength(2);
    for (const e of errors) {
      expect((e as Error).message).not.toContain(KEY);
      expect((e as Error).stack ?? '').not.toContain(KEY);
      expect(JSON.stringify(e)).not.toContain(KEY);
    }
    for (const line of state.logs) expect(line).not.toContain(KEY);
  });

  it('never puts the key in an error while the key is still in use', async () => {
    const { cg, state } = setup({ apiKey: KEY });
    state.answer = () => {
      throw new TypeError(`fetch failed ${KEY}`);
    };
    const error = await cg.get('/a', {}).catch((e: unknown) => e) as CoinGeckoError;
    expect(error).toBeInstanceOf(CoinGeckoError);
    expect(error.message).not.toContain(KEY);
    expect(error.stack ?? '').not.toContain(KEY);
    state.answer = () => new Response(`{"error":"server ${KEY}"}`, { status: 500 });
    const second = await cg.get('/a', {}).catch((e: unknown) => e) as CoinGeckoError;
    expect(second.message).not.toContain(KEY);
    for (const line of state.logs) expect(line).not.toContain(KEY);
  });
});
