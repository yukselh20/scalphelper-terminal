import { fromV1, validateWorkspaceFile, type WorkspaceFile } from '@scalphelper/shared';
import { readV1Workspace, removeV1Workspace } from './workspaceStorage';

/** A save goes out this long after the last change. */
export const SAVE_DELAY_MS = 500;
/** A copy of an unsaved change kept in this browser while the window closes. */
export const PENDING_KEY = 'scalphelper.workspace.pending';
/** Browsers send keep-alive requests only up to 64 KB in total; this leaves room for the rest. */
export const KEEPALIVE_MAX_BYTES = 60_000;

type Reply = { status: number; body: unknown };

export interface WorkspaceSyncDeps {
  /** Rejects when the backend cannot be reached. */
  request(method: 'GET' | 'PUT', body?: string, keepalive?: boolean): Promise<Reply>;
  local: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  getFile(): WorkspaceFile;
  hydrate(file: WorkspaceFile): void;
  setRev(rev: number): void;
  /** One line for the status bar; null clears it. */
  notify(message: string | null): void;
  newId(): string;
  retryMs?: number;
}

interface Pending {
  fromRev: number;
  toRev: number;
  file: WorkspaceFile;
}

const CONFLICT = 'Workspace was changed in another window; showing the saved one.';
/** After a server error the next try waits twice as long as the last, up to this. */
export const MAX_RETRY_MS = 60_000;

const bytes = (text: string) => new TextEncoder().encode(text).length;
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/**
 * Keeps the server's workspace.json in step with the store: loads it before anything is drawn,
 * saves 500 ms after the last change (one PUT at a time, on the rev the server last gave), keeps
 * a change through a backend outage, and on closing the window sends what is unsaved with a
 * keep-alive request plus a local copy that the next start applies if the request was lost.
 */
export function createWorkspaceSync(deps: WorkspaceSyncDeps) {
  const retryMs = deps.retryMs ?? 2000;
  let ready = false;
  let disposed = false;
  /** A change not yet sent. */
  let dirty = false;
  /** Requests sent and not answered yet (a regular save, and possibly a keep-alive one). */
  let inFlight = 0;
  /** Removed from localStorage once the import has been saved. */
  let importingV1 = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let errorShown = false;
  /** Server errors (5xx) since the last successful save. */
  let serverErrors = 0;

  const local = {
    get: (key: string) => {
      try {
        return deps.local.getItem(key);
      } catch {
        return null;
      }
    },
    set: (key: string, value: string) => {
      try {
        deps.local.setItem(key, value);
      } catch {
        // Storage full or switched off: the keep-alive request is then the only copy.
      }
    },
    remove: (key: string) => {
      try {
        deps.local.removeItem(key);
      } catch {
        // as above
      }
    },
  };

  const clearTimers = () => {
    if (saveTimer) clearTimeout(saveTimer);
    if (retryTimer) clearTimeout(retryTimer);
    saveTimer = null;
    retryTimer = null;
  };
  const retryLater = (ms = retryMs) => {
    if (disposed || retryTimer) return;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      save();
    }, ms);
  };
  const reason = (reply: Reply) => {
    const error = (reply.body as { error?: unknown } | null)?.error;
    return typeof error === 'string' ? error : `the server refused it (HTTP ${reply.status})`;
  };
  const showError = (message: string) => {
    errorShown = true;
    deps.notify(`Workspace could not be saved: ${message}`);
  };

  const saved = (rev: number) => {
    serverErrors = 0;
    if (rev > deps.getFile().rev) deps.setRev(rev);
    if (!dirty && inFlight === 0) local.remove(PENDING_KEY);
    if (importingV1) {
      importingV1 = false;
      removeV1Workspace(deps.local);
    }
    if (errorShown) {
      errorShown = false;
      deps.notify(null);
    }
  };

  function save(): void {
    if (disposed || !ready || inFlight > 0 || !dirty) return;
    clearTimers();
    dirty = false;
    inFlight++;
    const file = deps.getFile();
    deps.request('PUT', JSON.stringify(file)).then(
      (reply) => {
        inFlight--;
        if (reply.status === 200 && isNumber((reply.body as { rev?: unknown } | null)?.rev)) {
          saved((reply.body as { rev: number }).rev);
        } else if (reply.status === 409) {
          const current = validateWorkspaceFile(reply.body);
          if (current.ok) {
            dirty = false;
            deps.hydrate(current.file);
            deps.notify(CONFLICT);
          } else {
            dirty = true;
            retryLater();
          }
          return;
        } else if (reply.status >= 400 && reply.status < 500) {
          // 400, 403, 413, 415: sending the same file again would get the same answer; the next
          // change tries again.
          showError(reason(reply));
          return;
        } else {
          // A server error (disk full, folder not writable) may pass: try again, less and less often.
          dirty = true;
          serverErrors++;
          showError(`${reason(reply)}. Trying again.`);
          retryLater(Math.min(retryMs * 2 ** (serverErrors - 1), MAX_RETRY_MS));
          return;
        }
        if (dirty) save();
      },
      () => {
        inFlight--;
        dirty = true;
        retryLater();
      },
    );
  }

  const readPending = (): Pending | null => {
    const text = local.get(PENDING_KEY);
    if (!text) return null;
    try {
      const raw = JSON.parse(text) as Partial<Pending>;
      if (!isNumber(raw.fromRev) || !isNumber(raw.toRev)) return null;
      return { fromRev: raw.fromRev, toRev: raw.toRev, file: raw.file as WorkspaceFile };
    } catch {
      return null;
    }
  };

  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  return {
    /** Loads the workspace (asking until the backend answers), then hydrates the store. */
    async start(): Promise<void> {
      let server: WorkspaceFile | null = null;
      while (!server && !disposed) {
        try {
          const reply = await deps.request('GET');
          const result = reply.status === 200 ? validateWorkspaceFile(reply.body) : null;
          if (result?.ok) server = result.file;
        } catch {
          // offline: ask again
        }
        if (!server) await wait(retryMs);
      }
      if (!server || disposed) return;

      const pending = readPending();
      local.remove(PENDING_KEY);
      const pendingFile = pending && pending.fromRev <= server.rev && server.rev <= pending.toRev ? validateWorkspaceFile({ ...pending.file, rev: server.rev }) : null;
      const v1 = server.rev === 0 ? readV1Workspace(deps.local) : null;
      if (pendingFile?.ok) {
        // The window closed before its last change reached the server: that change is the newest.
        deps.hydrate(pendingFile.file);
        dirty = true;
      } else if (v1) {
        deps.hydrate({ ...fromV1(v1, deps.newId), rev: server.rev });
        importingV1 = true;
        dirty = true;
      } else {
        deps.hydrate(server);
        removeV1Workspace(deps.local);
      }
      ready = true;
      save();
    },

    /** The store changed. */
    changed(): void {
      if (!ready || disposed) return;
      dirty = true;
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        save();
      }, SAVE_DELAY_MS);
    },

    /**
     * The window is closing or being hidden. Anything unsaved, or a save still on its way, is sent
     * at once with keep-alive (which survives the page) and copied to localStorage.
     */
    flush(): void {
      if (!ready || disposed || (!dirty && inFlight === 0)) return;
      clearTimers();
      const file = deps.getFile();
      const fromRev = file.rev;
      // A save on its way will move the server to rev + 1 if it arrives.
      const toRev = inFlight > 0 ? fromRev + 1 : fromRev;
      local.set(PENDING_KEY, JSON.stringify({ fromRev, toRev, file } satisfies Pending));
      const body = JSON.stringify({ ...file, rev: toRev });
      if (bytes(body) > KEEPALIVE_MAX_BYTES) {
        // Too big for a keep-alive request: the local copy is saved at the next start. If the
        // window stays open after all, saving goes on as usual.
        retryLater();
        return;
      }
      const wasDirty = dirty;
      dirty = false;
      inFlight++;
      deps.request('PUT', body, true).then(
        (reply) => {
          inFlight--;
          if (reply.status === 200 && isNumber((reply.body as { rev?: unknown } | null)?.rev)) saved((reply.body as { rev: number }).rev);
          else if (wasDirty) {
            // The window stayed open (it was only hidden) and the request did not get through.
            dirty = true;
            retryLater();
          }
        },
        () => {
          inFlight--;
          if (wasDirty) {
            dirty = true;
            retryLater();
          }
        },
      );
    },

    /** The backend connection is back: send what waits. */
    online(): void {
      if (!ready || disposed || !dirty || inFlight > 0) return;
      clearTimers();
      save();
    },

    dispose(): void {
      disposed = true;
      clearTimers();
    },
  };
}

export type WorkspaceSync = ReturnType<typeof createWorkspaceSync>;
