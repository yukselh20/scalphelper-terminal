import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type ApiDeps } from './api';
import { MarketStore } from './store';
import { ownOrigins } from './staticWeb';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'scalphelper-web-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><title>ScalpHelper</title>');
  writeFileSync(join(dir, 'assets', 'index-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'assets', 'index-abc123.css'), 'body{}');
  // A file next to the web folder: it must never be served.
  writeFileSync(`${dir}-secret.txt`, 'secret');
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(`${dir}-secret.txt`, { force: true });
});

let apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
  for (const app of apps) await app.close();
  apps = [];
});

function setup(webDir: string | undefined) {
  const calls: string[] = [];
  const deps: ApiDeps = {
    symbols: { all: () => [], has: () => false },
    store: new MarketStore(),
    cache: {
      candles: async () => {
        calls.push('candles');
        return { data: [], cache: 'miss', upstreamMs: 0 };
      },
      oiHistory: async () => ({ data: [], cache: 'miss', upstreamMs: 0 }),
      setPinned: () => {},
    },
    poller: { setFast: () => {}, onFastOi: () => {} },
    stream: { onKline: () => {}, onStatus: () => {}, status: () => 'up' },
    workspace: { get: () => ({}) as never, put: () => ({ status: 500, error: 'not used' }) },
    ratios: { series: async () => ({ data: [], cache: 'miss', upstreamMs: 0 }) },
    funding: { samples: () => [] },
    alerts: { store: { onChange: () => {} } as never, history: {} as never, status: () => [], ctx: () => ({ symbols: new Set(), lists: new Set() }) },
    depth: { setCoins: () => {}, onReading: () => {} },
    spot: { setCoins: () => {}, onPrice: () => {}, current: () => undefined },
    fundamentals: { table: () => [], want: () => {}, onRecord: () => {} },
    health: () => ({ ok: true, binance: { rest: true, ws: true }, proxy: false, symbols: 0, oiWindowMin: 15, weight: { used: 0, limit: 2400 }, oiHist: { used: 0, limit: 1000 }, sweep: { targetSec: 30, actualSec: 30 } }),
    flushMs: 0,
    allowedOrigins: ['http://127.0.0.1:5173', ...ownOrigins(8787)],
    ownHosts: ['127.0.0.1', 'localhost'],
    webDir,
  };
  const app = buildApp(deps);
  apps.push(app);
  return { app, calls };
}

describe('serving the built web app', () => {
  it('serves index.html at the root, not cached', async () => {
    const { app } = setup(dir);
    const res = await app.inject({ url: '/', headers: { host: '127.0.0.1:8787', 'sec-fetch-site': 'none' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.body).toContain('<title>ScalpHelper</title>');
  });

  it('serves index.html for an app route, so a reload on a coin URL works', async () => {
    const { app } = setup(dir);
    const res = await app.inject({ url: '/chart/binance/btcusdt-perp?perf=1', headers: { host: 'localhost:8787' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<title>ScalpHelper</title>');
  });

  it('serves hashed assets with their type and a long cache time', async () => {
    const { app } = setup(dir);
    const js = await app.inject({ url: '/assets/index-abc123.js', headers: { host: '127.0.0.1:8787', 'sec-fetch-site': 'same-origin' } });
    expect(js.statusCode).toBe(200);
    expect(js.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(js.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(js.body).toBe('console.log(1)');
    const css = await app.inject({ url: '/assets/index-abc123.css', headers: { host: '127.0.0.1:8787' } });
    expect(css.headers['content-type']).toBe('text/css; charset=utf-8');
  });

  it('answers a missing file with 404, not with the app page', async () => {
    const { app } = setup(dir);
    expect((await app.inject({ url: '/assets/gone.js', headers: { host: '127.0.0.1:8787' } })).statusCode).toBe(404);
    expect((await app.inject({ url: '/favicon.ico', headers: { host: '127.0.0.1:8787' } })).statusCode).toBe(404);
  });

  it('never serves a file outside the web folder', async () => {
    const { app } = setup(dir);
    const name = `${dir.split(/[\\/]/).pop()}-secret.txt`;
    for (const url of [`/../${name}`, `/%2e%2e/${name}`, `/assets/../../${name}`, `/..%2f${name}`, `/..%5c${name}`]) {
      const res = await app.inject({ url, headers: { host: '127.0.0.1:8787' } });
      expect(res.body, url).not.toContain('secret');
    }
  });

  it('keeps unknown API paths as JSON 404s', async () => {
    const { app } = setup(dir);
    for (const url of ['/api/v1/nope', '/api', '/ws/extra']) {
      const res = await app.inject({ url, headers: { host: '127.0.0.1:8787' } });
      expect(res.statusCode, url).toBe(404);
      expect(res.body, url).not.toContain('<title>');
    }
  });

  it('applies the same Host and Origin rule to the page and its files', async () => {
    const { app } = setup(dir);
    for (const url of ['/', '/assets/index-abc123.js', '/chart/binance/btcusdt-perp']) {
      expect((await app.inject({ url, headers: { host: 'evil.example:8787' } })).statusCode, url).toBe(403);
      expect((await app.inject({ url, headers: { host: '127.0.0.1:8787', origin: 'http://evil.example' } })).statusCode, url).toBe(403);
      expect((await app.inject({ url, headers: { host: '127.0.0.1:8787', 'sec-fetch-site': 'cross-site' } })).statusCode, url).toBe(403);
    }
  });

  it('only answers GET and HEAD', async () => {
    const { app } = setup(dir);
    const res = await app.inject({ method: 'POST', url: '/', headers: { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' } });
    expect(res.statusCode).toBe(404);
  });

  it('lets the page served from the backend use the API', async () => {
    const { app } = setup(dir);
    const res = await app.inject({ url: '/api/v1/health', headers: { host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' } });
    expect(res.statusCode).toBe(200);
  });

  it('serves nothing but the API when no web folder is given', async () => {
    const { app } = setup(undefined);
    expect((await app.inject({ url: '/', headers: { host: '127.0.0.1:8787' } })).statusCode).toBe(404);
  });

  it('says how to build when the web folder has no index.html', async () => {
    const { app } = setup(join(dir, 'assets'));
    const res = await app.inject({ url: '/', headers: { host: '127.0.0.1:8787' } });
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('npm run build');
  });
});

describe('ownOrigins', () => {
  it('lists the origins the backend itself is opened at', () => {
    expect(ownOrigins(8787)).toEqual(['http://127.0.0.1:8787', 'http://localhost:8787']);
  });
});
