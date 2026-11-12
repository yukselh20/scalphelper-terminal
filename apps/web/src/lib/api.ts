const OFFLINE = 'Backend offline';

/** GET a JSON resource from our backend; throws with a message fit to show the user. */
export async function api<T>(path: string, signal?: AbortSignal): Promise<T> {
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
    if (body && typeof body === 'object' && 'error' in body) throw new Error(String((body as { error: unknown }).error));
    // Our backend always answers errors with JSON. A 5xx without it is the dev proxy failing to reach it.
    if (res.status >= 500) throw new Error(OFFLINE);
    throw new Error(`The backend answered with an unexpected error (${res.status})`);
  }
  if (body === null) throw new Error('The backend returned an unreadable response');
  return body as T;
}
