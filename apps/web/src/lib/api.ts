const OFFLINE = 'Backend offline';

/** An error answer from our backend. `retryInMs` is set when the backend says when to try again. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryInMs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Where the backend got its answer from, read from the Server-Timing header. */
export type CacheInfo = 'hit' | 'miss' | 'stale' | null;

function cacheInfo(res: Response): CacheInfo {
  const match = /cache;desc=(hit|miss|stale)/.exec(res.headers.get('server-timing') ?? '');
  return (match?.[1] as CacheInfo) ?? null;
}

/** GET a JSON resource from our backend, with whether the backend had it cached. */
export async function apiTimed<T>(path: string, signal?: AbortSignal): Promise<{ body: T; cache: CacheInfo }> {
  let res: Response;
  try {
    res = await fetch(path, { signal });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new Error(OFFLINE);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    // handled below
  }
  if (!res.ok) {
    if (body && typeof body === 'object' && 'error' in body) {
      const retry = Number((body as { retryInMs?: unknown }).retryInMs);
      throw new ApiError(String((body as { error: unknown }).error), res.status, Number.isFinite(retry) && retry > 0 ? retry : undefined);
    }
    // Our backend always answers errors with JSON. A 5xx without it is the dev proxy failing to reach it.
    if (res.status >= 500) throw new Error(OFFLINE);
    throw new Error(`The backend answered with an unexpected error (${res.status})`);
  }
  if (body === null) throw new Error('The backend returned an unreadable response');
  return { body: body as T, cache: cacheInfo(res) };
}

/** GET a JSON resource from our backend; throws with a message fit to show the user. */
export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
  return (await apiTimed<T>(path, signal)).body;
}
