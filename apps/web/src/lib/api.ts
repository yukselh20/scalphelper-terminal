import type { AlertEntry, AlertRule, AlertStatus, JournalReply, TradeInput, TradeView } from '@scalphelper/shared';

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

/**
 * Sends to our backend and returns the status and the parsed body (null when it is not JSON),
 * without throwing on an error status. Rejects when the backend cannot be reached at all.
 */
export async function apiSend(method: 'GET' | 'PUT', path: string, body?: string, keepalive?: boolean): Promise<{ status: number; body: unknown }> {
  let res: Response;
  try {
    res = await fetch(path, body === undefined ? { method } : { method, body, keepalive: keepalive === true, headers: { 'content-type': 'application/json' } });
  } catch {
    throw new Error(OFFLINE);
  }
  const text = await res.text();
  try {
    return { status: res.status, body: JSON.parse(text) };
  } catch {
    return { status: res.status, body: null };
  }
}

/**
 * Sends JSON (or nothing) and returns the parsed answer; an error answer throws ApiError with the
 * backend's message, so a form can show it as it is.
 */
export async function apiJson<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, body === undefined ? { method } : { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  } catch {
    throw new Error(OFFLINE);
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    // handled below
  }
  if (!res.ok) {
    if (parsed && typeof parsed === 'object' && 'error' in parsed) throw new ApiError(String((parsed as { error: unknown }).error), res.status);
    if (res.status >= 500) throw new Error(OFFLINE);
    throw new Error(`The backend answered with an unexpected error (${res.status})`);
  }
  return parsed as T;
}

// ---- alerts ----

export interface AlertsReply {
  rev: number;
  rules: AlertRule[];
  status: AlertStatus[];
  /** Problems the server wants shown (an unreadable alerts file, history not saved). */
  notices: string[];
}
export interface ImportReply {
  added: string[];
  replaced: string[];
  refused: { id?: string; error: string }[];
}

export const getAlerts = () => apiJson<AlertsReply>('GET', '/api/v1/alerts');
export const createAlert = (rule: unknown) => apiJson<AlertRule>('POST', '/api/v1/alerts', rule);
export const updateAlert = (id: string, rule: unknown) => apiJson<AlertRule>('PUT', `/api/v1/alerts/${encodeURIComponent(id)}`, rule);
export const deleteAlert = (id: string) => apiJson<unknown>('DELETE', `/api/v1/alerts/${encodeURIComponent(id)}`);
export const importAlerts = (file: unknown) => apiJson<ImportReply>('POST', '/api/v1/alerts/import', file);
export const getAlertHistory = (before?: number) => apiJson<AlertEntry[]>('GET', `/api/v1/alerts/history${before === undefined ? '' : `?before=${before}`}`);
export const ackAlerts = (seq: number) => apiJson<unknown>('POST', '/api/v1/alerts/ack', { seq }).then(() => {});

// ---- trade journal ----

const tradePath = (id: string, what: 'close' | 'void' | 'stop') => `/api/v1/journal/${encodeURIComponent(id)}/${what}`;
export const getJournal = () => apiJson<JournalReply>('GET', '/api/v1/journal');
export const logTrade = (trade: TradeInput) => apiJson<TradeView>('POST', '/api/v1/journal', trade);
export const moveTradeStop = (id: string, stop: number) => apiJson<TradeView>('POST', tradePath(id, 'stop'), { stop });
export const closeTrade = (id: string) => apiJson<TradeView>('POST', tradePath(id, 'close'), {});
export const voidTrade = (id: string, reason: string) => apiJson<TradeView>('POST', tradePath(id, 'void'), { reason });
