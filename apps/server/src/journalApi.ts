import type { JournalReply } from '@scalphelper/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { JournalStore } from './journalStore';
import type { JournalAnswer, JournalTracker } from './journalTracker';

export interface JournalDeps {
  store: Pick<JournalStore, 'trades' | 'rev' | 'notices' | 'onChange'>;
  tracker: Pick<JournalTracker, 'log' | 'close' | 'voidTrade' | 'moveStop'>;
  /** Binance's time, which stamps every trade. */
  now(): number | null;
}

/** Largest body: a trade with its note and tags is far below. */
const BODY_LIMIT = 16_384;

/**
 * The journal's calls: read, log, close, tighten the stop, void. There is none that changes or deletes
 * a saved line. Time and price are never taken from the browser.
 */
export function journalRoutes(app: FastifyInstance, journal: JournalDeps, isJson: (request: FastifyRequest) => boolean): void {
  const route = {
    bodyLimit: BODY_LIMIT,
    preValidation: async (request: FastifyRequest, reply: FastifyReply) => {
      if (!isJson(request)) await reply.code(415).send({ error: 'A trade must be sent as application/json' });
    },
  };
  const answer = (reply: FastifyReply, result: JournalAnswer) => (result.status === 200 ? result.trade : reply.code(result.status).send({ error: result.error }));
  const idOf = (request: FastifyRequest) => (request.params as { id: string }).id;

  app.get('/api/v1/journal', async (): Promise<JournalReply> => ({ rev: journal.store.rev(), now: journal.now(), trades: journal.store.trades(), notices: journal.store.notices() }));
  app.post('/api/v1/journal', route, async (request, reply) => answer(reply, await journal.tracker.log(request.body)));
  app.post('/api/v1/journal/:id/close', route, async (request, reply) => answer(reply, await journal.tracker.close(idOf(request))));
  app.post('/api/v1/journal/:id/stop', route, async (request, reply) =>
    answer(reply, await journal.tracker.moveStop(idOf(request), (request.body as { stop?: unknown } | null)?.stop)),
  );
  app.post('/api/v1/journal/:id/void', route, async (request, reply) =>
    answer(reply, await journal.tracker.voidTrade(idOf(request), (request.body as { reason?: unknown } | null)?.reason)),
  );
}
