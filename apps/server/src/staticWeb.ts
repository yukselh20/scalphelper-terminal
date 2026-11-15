import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/** The browser origins of a page served by the backend itself. */
export function ownOrigins(port: number): string[] {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
}

/** The file a URL path names inside `root`, or null when it would lie outside it. */
function fileFor(root: string, urlPath: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (path.includes('\0') || path.includes('\\')) return null;
  const file = resolve(root, `.${path}`);
  return file === root || file.startsWith(root + sep) ? file : null;
}

/**
 * Serves the built web app (`apps/web/dist`) from the backend, so the production build can be used
 * day to day on one address. Registered as the not-found handler: API routes and /ws are matched
 * first, and the Origin / Host hook of the API has already run for every request that gets here.
 * A path without a file extension is an app route (/chart/binance/…) and gets index.html.
 */
export function serveWeb(app: FastifyInstance, webDir: string): void {
  const root = resolve(webDir);
  const notFound = (reply: FastifyReply) => reply.code(404).send({ error: 'Not found' });

  app.setNotFoundHandler(async (request: FastifyRequest, reply: FastifyReply) => {
    const path = request.url.split('?')[0]!;
    const isApi = path === '/api' || path.startsWith('/api/') || path === '/ws' || path.startsWith('/ws/');
    if (isApi || (request.method !== 'GET' && request.method !== 'HEAD')) return notFound(reply);

    const isAsset = extname(path) !== '';
    const file = isAsset ? fileFor(root, path) : resolve(root, 'index.html');
    if (!file) return notFound(reply);
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      if (isAsset) return notFound(reply);
      return reply.code(503).type('text/plain; charset=utf-8').send('The web app has not been built yet. Run "npm run build" (or "npm start", which builds first).');
    }
    // Vite puts a content hash in the names under /assets, so those never change; the page itself must be re-checked.
    const hashed = path.startsWith('/assets/');
    return reply
      .header('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache')
      .type(TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream')
      .send(body);
  });
}
