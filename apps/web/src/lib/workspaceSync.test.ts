import { defaultWorkspace, defaultWorkspaceFile, newTab, type WorkspaceFile } from '@scalphelper/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEY } from './workspaceStorage';
import { KEEPALIVE_MAX_BYTES, PENDING_KEY, SAVE_DELAY_MS, createWorkspaceSync } from './workspaceSync';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function ids(prefix = 'id') {
  let n = 0;
  return () => `${prefix}${++n}`;
}
/** A server file at `rev`; `marker` goes into the Signals list so files can be told apart. */
const serverFile = (rev: number, marker = 'SERVER_PERP'): WorkspaceFile => {
  const file = defaultWorkspaceFile(ids('s'));
  return { ...file, rev, lists: [{ ...file.lists[0]!, symbols: [marker] }] };
};
const markerOf = (file: { lists: { symbols: string[] }[] }) => file.lists[0]!.symbols[0];

interface Call {
  method: 'GET' | 'PUT';
  body: any;
  keepalive: boolean;
}
type Reply = { status: number; body: unknown };

function deferred() {
  let resolve!: (reply: Reply) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<Reply>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function harness(opts: { server?: WorkspaceFile; local?: Record<string, string> } = {}) {
  let server = opts.server ?? serverFile(4);
  const calls: Call[] = [];
  /** One-shot answers, used in order before the default behaviour of a real server. */
  const script: ((call: Call) => Promise<Reply> | Reply)[] = [];
  const answer = (call: Call): Reply => {
    if (call.method === 'GET') return { status: 200, body: JSON.parse(JSON.stringify(server)) };
    if (call.body.rev !== server.rev) return { status: 409, body: JSON.parse(JSON.stringify(server)) };
    server = { ...call.body, rev: server.rev + 1 };
    return { status: 200, body: { rev: server.rev } };
  };
  const request = vi.fn((method: 'GET' | 'PUT', body?: string, keepalive?: boolean) => {
    const call: Call = { method, body: body === undefined ? undefined : JSON.parse(body), keepalive: keepalive === true };
    calls.push(call);
    const next = script.shift();
    return Promise.resolve(next ? next(call) : answer(call));
  });
  const storage = new Map<string, string>(Object.entries(opts.local ?? {}));
  const localCalls: string[] = [];
  const local = {
    getItem: (key: string) => {
      localCalls.push(`get ${key}`);
      return storage.get(key) ?? null;
    },
    setItem: (key: string, value: string) => {
      localCalls.push(`set ${key}`);
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      localCalls.push(`remove ${key}`);
      storage.delete(key);
    },
  };
  const state = { file: null as WorkspaceFile | null };
  const hydrated: WorkspaceFile[] = [];
  const notes: (string | null)[] = [];
  const sync = createWorkspaceSync({
    request,
    local,
    getFile: () => state.file!,
    hydrate: (file) => {
      state.file = file;
      hydrated.push(file);
    },
    setRev: (rev) => void (state.file = { ...state.file!, rev }),
    notify: (message) => notes.push(message),
    newId: ids('n'),
    retryMs: 2000,
  });
  /** A user change: the file the store now holds, with a marker to recognise it by. */
  const change = (marker: string) => {
    state.file = { ...state.file!, lists: [{ ...state.file!.lists[0]!, symbols: [marker] }] };
    sync.changed();
  };
  const puts = () => calls.filter((c) => c.method === 'PUT');
  return { sync, calls, puts, script, storage, local, localCalls, state, hydrated, notes, change, server: () => server, setServer: (f: WorkspaceFile) => void (server = f) };
}

describe('workspaceSync: start', () => {
  it('hydrates the server file and saves nothing', async () => {
    const h = harness();
    await h.sync.start();
    expect(h.hydrated).toHaveLength(1);
    expect(markerOf(h.hydrated[0]!)).toBe('SERVER_PERP');
    expect(h.state.file!.rev).toBe(4);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.puts()).toEqual([]);
  });

  it('keeps asking while the backend is down', async () => {
    const h = harness();
    h.script.push(
      () => Promise.reject(new Error('Backend offline')),
      () => ({ status: 502, body: null }),
    );
    const started = h.sync.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.calls).toHaveLength(2);
    expect(h.hydrated).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    await started;
    expect(h.calls).toHaveLength(3);
    expect(h.hydrated).toHaveLength(1);
  });

  it('imports the 2a workspace when the server has never saved one, and removes it after the save', async () => {
    const v1 = newTab(defaultWorkspace(ids('v')), ids('w'));
    const h = harness({ server: serverFile(0), local: { [STORAGE_KEY]: JSON.stringify(v1) } });
    const save = deferred();
    h.script.push((call) => ({ status: 200, body: JSON.parse(JSON.stringify(h.server())) }));
    h.script.push(() => save.promise);
    await h.sync.start();
    const file = h.hydrated[0]!;
    expect(file.layouts[0]!.state.tabs).toEqual(v1.tabs);
    expect(file.layouts[0]!.state.activeTabId).toBe(v1.activeTabId);
    expect(h.puts()).toHaveLength(1);
    expect(h.puts()[0]!.body.rev).toBe(0);
    expect(h.storage.has(STORAGE_KEY)).toBe(true);
    save.resolve({ status: 200, body: { rev: 1 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.storage.has(STORAGE_KEY)).toBe(false);
    expect(h.state.file!.rev).toBe(1);
  });

  it('ignores and removes the 2a workspace when the server already has one', async () => {
    const v1 = defaultWorkspace(ids('v'));
    const h = harness({ server: serverFile(3), local: { [STORAGE_KEY]: JSON.stringify(v1) } });
    await h.sync.start();
    expect(markerOf(h.hydrated[0]!)).toBe('SERVER_PERP');
    expect(h.storage.has(STORAGE_KEY)).toBe(false);
    expect(h.puts()).toEqual([]);
  });
});

describe('workspaceSync: saving', () => {
  it('makes one PUT 500 ms after the last of several changes, with the rev the server gave', async () => {
    const h = harness();
    await h.sync.start();
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(200);
    h.change('B_PERP');
    await vi.advanceTimersByTimeAsync(200);
    h.change('C_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
    expect(h.puts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.puts()).toHaveLength(1);
    expect(h.puts()[0]).toMatchObject({ keepalive: false, body: { rev: 4 } });
    expect(markerOf(h.puts()[0]!.body)).toBe('C_PERP');
    expect(h.state.file!.rev).toBe(5);
  });

  it('saves a change made during a PUT with a second PUT on the new rev', async () => {
    const h = harness();
    await h.sync.start();
    const first = deferred();
    h.script.push(() => first.promise);
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(1);
    h.change('B_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(1); // one at a time
    first.resolve({ status: 200, body: { rev: 5 } });
    h.setServer({ ...h.server(), rev: 5 });
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(2);
    expect(h.puts()[1]!.body.rev).toBe(5);
    expect(markerOf(h.puts()[1]!.body)).toBe('B_PERP');
  });

  it('on 409 shows the saved file and says so', async () => {
    const h = harness();
    await h.sync.start();
    h.setServer(serverFile(9, 'OTHER_WINDOW_PERP'));
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.hydrated).toHaveLength(2);
    expect(markerOf(h.state.file!)).toBe('OTHER_WINDOW_PERP');
    expect(h.state.file!.rev).toBe(9);
    expect(h.notes).toContain('Workspace was changed in another window; showing the saved one.');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.puts()).toHaveLength(1);
  });

  it('on 400 says why and does not try again until the next change', async () => {
    const h = harness();
    await h.sync.start();
    h.script.push(() => ({ status: 400, body: { error: 'layouts[0].name: needs 1 to 40 characters' } }));
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.notes).toContain('Workspace could not be saved: layouts[0].name: needs 1 to 40 characters');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(h.puts()).toHaveLength(1);
    h.change('B_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(2);
  });

  it.each([
    [403, { error: 'Origin not allowed' }, 'Workspace could not be saved: Origin not allowed'],
    [413, { error: 'Request body is too large' }, 'Workspace could not be saved: Request body is too large'],
    [415, null, 'Workspace could not be saved: the server refused it (HTTP 415)'],
  ])('on %i says why and does not try again until the next change', async (status, body, note) => {
    const h = harness();
    await h.sync.start();
    h.script.push(() => ({ status, body }));
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.notes).toEqual([note]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.puts()).toHaveLength(1);
    h.change('B_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(2);
    expect(h.notes.at(-1)).toBeNull();
  });

  it('on a server error says so and tries again after 2, 4, 8 … s, at most 60 s apart, until it saves', async () => {
    const h = harness();
    await h.sync.start();
    for (let i = 0; i < 7; i++) h.script.push(() => ({ status: 500, body: { error: 'Could not write the workspace file' } }));
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(1);
    expect(h.notes).toEqual(['Workspace could not be saved: Could not write the workspace file. Trying again.']);
    const gaps = [2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000];
    for (const [i, gap] of gaps.entries()) {
      await vi.advanceTimersByTimeAsync(gap - 1);
      expect(h.puts()).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.puts()).toHaveLength(i + 2);
    }
    expect(markerOf(h.server())).toBe('A_PERP');
    expect(h.notes.at(-1)).toBeNull();
    // Saved: the next failure starts at 2 s again.
    h.script.push(() => ({ status: 503, body: null }));
    h.change('B_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS + 2000);
    expect(h.puts()).toHaveLength(10);
    expect(h.notes.at(-2)).toBe('Workspace could not be saved: the server refused it (HTTP 503). Trying again.');
  });

  it('keeps an unsaved change while the backend is unreachable: retries every 2 s and at once on online()', async () => {
    const h = harness();
    await h.sync.start();
    h.script.push(
      () => Promise.reject(new Error('Backend offline')),
      () => ({ status: 503, body: { error: 'busy' } }),
      () => Promise.reject(new Error('Backend offline')),
    );
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1999);
    expect(h.puts()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.puts()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(500);
    h.sync.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.puts()).toHaveLength(3);
    h.sync.online();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.puts()).toHaveLength(4);
    expect(h.state.file!.rev).toBe(5);
    expect(markerOf(h.server())).toBe('A_PERP');
  });
});

describe('workspaceSync: flush on close', () => {
  const pendingOf = (h: ReturnType<typeof harness>) => JSON.parse(h.storage.get(PENDING_KEY)!);

  it('sends an unsaved change with keep-alive and keeps a pending copy', async () => {
    const h = harness();
    await h.sync.start();
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(100);
    h.sync.flush();
    expect(h.puts()).toHaveLength(1);
    expect(h.puts()[0]).toMatchObject({ keepalive: true, body: { rev: 4 } });
    expect(markerOf(h.puts()[0]!.body)).toBe('A_PERP');
    expect(pendingOf(h)).toMatchObject({ fromRev: 4, toRev: 4 });
    expect(markerOf(pendingOf(h).file)).toBe('A_PERP');
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.puts()).toHaveLength(1); // the timer was cancelled
  });

  it('sends a change made during an in-flight save on the rev that save will give', async () => {
    const h = harness();
    await h.sync.start();
    const first = deferred();
    h.script.push(() => first.promise);
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    h.change('B_PERP');
    h.sync.flush();
    const keepAlive = h.puts().filter((c) => c.keepalive);
    expect(keepAlive).toHaveLength(1);
    expect(keepAlive[0]!.body.rev).toBe(5);
    expect(markerOf(keepAlive[0]!.body)).toBe('B_PERP');
    expect(pendingOf(h)).toMatchObject({ fromRev: 4, toRev: 5 });
  });

  it('also covers a save still on its way with nothing newer, since closing may cancel it', async () => {
    const h = harness();
    await h.sync.start();
    h.script.push(() => deferred().promise);
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    h.sync.flush();
    const keepAlive = h.puts().filter((c) => c.keepalive);
    expect(keepAlive).toHaveLength(1);
    expect(keepAlive[0]!.body.rev).toBe(5);
    expect(markerOf(keepAlive[0]!.body)).toBe('A_PERP');
    expect(pendingOf(h)).toMatchObject({ fromRev: 4, toRev: 5 });
  });

  it('goes on saving as usual when the window stays open after a flush', async () => {
    const h = harness();
    await h.sync.start();
    h.change('A_PERP');
    h.sync.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.state.file!.rev).toBe(5);
    expect(h.storage.has(PENDING_KEY)).toBe(false);
    h.change('B_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    expect(h.puts()).toHaveLength(2);
    expect(h.puts()[1]).toMatchObject({ keepalive: false, body: { rev: 5 } });
    expect(markerOf(h.server())).toBe('B_PERP');
  });

  it('writes only the pending copy when the file is over the keep-alive limit', async () => {
    const h = harness();
    await h.sync.start();
    const big = Array.from({ length: 2000 }, (_, i) => `SYMBOL${i}`.padEnd(36, 'X'));
    h.state.file = { ...h.state.file!, lists: [{ ...h.state.file!.lists[0]!, symbols: big }] };
    h.sync.changed();
    expect(JSON.stringify(h.state.file).length).toBeGreaterThan(70_000);
    expect(KEEPALIVE_MAX_BYTES).toBe(60_000);
    h.sync.flush();
    expect(h.puts()).toEqual([]);
    expect(pendingOf(h).file.lists[0].symbols).toHaveLength(2000);
  });

  it('does nothing when nothing is unsaved', async () => {
    const h = harness();
    await h.sync.start();
    h.change('A_PERP');
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    const before = { calls: h.calls.length, local: h.localCalls.length };
    h.sync.flush();
    expect(h.calls.length).toBe(before.calls);
    expect(h.localCalls.length).toBe(before.local);
  });

  it.each([4, 5])('applies the pending copy at the next start when the server is at rev %i, and saves it', async (rev) => {
    const pending = { fromRev: 4, toRev: 5, file: { ...serverFile(4, 'PENDING_PERP') } };
    const h = harness({ server: serverFile(rev), local: { [PENDING_KEY]: JSON.stringify(pending) } });
    await h.sync.start();
    expect(markerOf(h.state.file!)).toBe('PENDING_PERP');
    expect(h.storage.has(PENDING_KEY)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.puts()).toHaveLength(1);
    expect(h.puts()[0]!.body.rev).toBe(rev);
    expect(markerOf(h.server())).toBe('PENDING_PERP');
  });

  it('drops the pending copy when the server got past it', async () => {
    const pending = { fromRev: 4, toRev: 5, file: serverFile(4, 'PENDING_PERP') };
    const h = harness({ server: serverFile(6), local: { [PENDING_KEY]: JSON.stringify(pending) } });
    await h.sync.start();
    expect(markerOf(h.state.file!)).toBe('SERVER_PERP');
    expect(h.storage.has(PENDING_KEY)).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.puts()).toEqual([]);
  });

  it('drops a pending copy that cannot be read', async () => {
    const h = harness({ local: { [PENDING_KEY]: '{"fromRev":4,' } });
    await h.sync.start();
    expect(markerOf(h.state.file!)).toBe('SERVER_PERP');
    expect(h.storage.has(PENDING_KEY)).toBe(false);
  });
});
