import { defaultWorkspaceFile, type WorkspaceFile } from '@scalphelper/shared';
import * as realFs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceStore } from './workspaceStore';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function ids() {
  let n = 0;
  return () => `id${++n}`;
}

function setup(opts: { fs?: ConstructorParameters<typeof WorkspaceStore>[0]['fs'] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-ws-'));
  dirs.push(dir);
  const logs: string[] = [];
  const make = () => new WorkspaceStore({ dir, log: (m) => logs.push(m), newId: ids(), now: () => Date.UTC(2026, 10, 16, 9, 5, 7), ...(opts.fs ? { fs: opts.fs } : {}) });
  return { dir, logs, make, path: (name: string) => join(dir, name) };
}

/** A file as the browser would send it: based on `rev`, with one change so it is told apart. */
const edited = (rev: number, marker: string): WorkspaceFile => {
  const file = defaultWorkspaceFile(ids());
  return { ...file, rev, lists: [{ ...file.lists[0]!, symbols: [marker] }] };
};
const json = (file: WorkspaceFile) => JSON.parse(JSON.stringify(file));
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

describe('WorkspaceStore', () => {
  it('serves the default with rev 0 when there is no file, and writes nothing', () => {
    const { dir, make } = setup();
    const store = make();
    store.load();
    expect(store.get().rev).toBe(0);
    expect(store.get().layouts[0]!.name).toBe('Default');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('stores a put as rev 1, and keeps the previous file as the backup on the next one', () => {
    const { make, path } = setup();
    const store = make();
    store.load();
    expect(store.put(json(edited(0, 'A_PERP')))).toEqual({ status: 200, rev: 1 });
    expect(store.get().rev).toBe(1);
    expect(readJson(path('workspace.json'))).toMatchObject({ rev: 1, lists: [{ symbols: ['A_PERP'] }] });
    expect(store.put(json(edited(1, 'B_PERP')))).toEqual({ status: 200, rev: 2 });
    expect(readJson(path('workspace.json'))).toMatchObject({ rev: 2, lists: [{ symbols: ['B_PERP'] }] });
    expect(readJson(path('workspace.bak.json'))).toMatchObject({ rev: 1, lists: [{ symbols: ['A_PERP'] }] });
    expect(existsSync(path('workspace.tmp.json'))).toBe(false);
    // A new start reads what was stored.
    const again = make();
    again.load();
    expect(again.get()).toEqual(store.get());
  });

  it('answers a stale rev with 409 and the current file, and writes nothing', () => {
    const { make, path } = setup();
    const store = make();
    store.load();
    store.put(json(edited(0, 'A_PERP')));
    const before = readFileSync(path('workspace.json'), 'utf8');
    const result = store.put(json(edited(0, 'B_PERP')));
    expect(result.status).toBe(409);
    if (result.status === 409) expect(result.file).toEqual(store.get());
    expect(store.get().lists[0]!.symbols).toEqual(['A_PERP']);
    expect(readFileSync(path('workspace.json'), 'utf8')).toBe(before);
  });

  it('answers an invalid body with 400 naming the problem, and writes nothing', () => {
    const { dir, make } = setup();
    const store = make();
    store.load();
    const bad = json(edited(0, 'A_PERP'));
    bad.layouts[0].state.tabs = [];
    const result = store.put(bad);
    expect(result.status).toBe(400);
    if (result.status === 400) expect(result.error).toMatch(/^layouts\[0\]\.state\.tabs/);
    expect(store.put('nonsense').status).toBe(400);
    expect(readdirSync(dir)).toEqual([]);
    expect(store.get().rev).toBe(0);
  });

  it('serves the backup when workspace.json is corrupt, keeps the bad file aside and logs it once', () => {
    const { dir, make, path, logs } = setup();
    writeFileSync(path('workspace.json'), '{"version":2,"rev":');
    writeFileSync(path('workspace.bak.json'), JSON.stringify({ ...edited(4, 'BAK_PERP') }));
    const store = make();
    store.load();
    expect(store.get()).toMatchObject({ rev: 4, lists: [{ symbols: ['BAK_PERP'] }] });
    expect(readdirSync(dir).sort()).toEqual(['workspace.bad-20261116-090507.json', 'workspace.bak.json']);
    expect(readFileSync(path('workspace.bad-20261116-090507.json'), 'utf8')).toBe('{"version":2,"rev":');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/workspace\.json.*workspace\.bad-20261116-090507\.json.*backup/);
  });

  it('treats a file that does not validate like a corrupt one', () => {
    const { make, path } = setup();
    writeFileSync(path('workspace.json'), JSON.stringify({ version: 2, rev: 3, layouts: [] }));
    const store = make();
    store.load();
    expect(store.get().rev).toBe(0);
    expect(existsSync(path('workspace.bad-20261116-090507.json'))).toBe(true);
  });

  it('falls back to the default when the backup is bad too', () => {
    const { dir, make, path, logs } = setup();
    writeFileSync(path('workspace.json'), 'garbage');
    writeFileSync(path('workspace.bak.json'), 'more garbage');
    const store = make();
    store.load();
    expect(store.get().rev).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(['workspace.bad-20261116-090507.json', 'workspace.bak.bad-20261116-090507.json']);
    expect(logs.join('\n')).toMatch(/default/);
  });

  it('retries a rename that the system refuses for a moment (EPERM twice, then fine)', () => {
    let failures = 2;
    const fs = {
      ...realFs,
      renameSync: (from: realFs.PathLike, to: realFs.PathLike) => {
        if (failures-- > 0) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
        realFs.renameSync(from, to);
      },
    };
    const { make, path } = setup({ fs });
    const store = make();
    store.load();
    expect(store.put(json(edited(0, 'A_PERP')))).toEqual({ status: 200, rev: 1 });
    expect(readJson(path('workspace.json')).rev).toBe(1);
  });

  it('answers 500 and keeps the old file and the memory copy when the rename never succeeds', () => {
    let attempts = 0;
    const fs = {
      ...realFs,
      renameSync: () => {
        attempts++;
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      },
    };
    const { make, path } = setup();
    // First a good file on disk, written by a store with the real file system.
    const first = make();
    first.load();
    first.put(json(edited(0, 'A_PERP')));
    const before = readFileSync(path('workspace.json'), 'utf8');

    const dir = path('');
    const logs: string[] = [];
    const store = new WorkspaceStore({ dir, log: (m) => logs.push(m), newId: ids(), fs });
    store.load();
    const current = store.get();
    const result = store.put(json(edited(1, 'B_PERP')));
    expect(result).toEqual({ status: 500, error: 'the data folder could not be written to' });
    expect(attempts).toBe(4);
    expect(store.get()).toEqual(current);
    expect(readFileSync(path('workspace.json'), 'utf8')).toBe(before);
    expect(logs.join('\n')).toMatch(/EPERM/);
  });
});

describe('WorkspaceStore against a power cut', () => {
  /** The real file system, recording what is flushed and renamed, by file name. */
  function recordingFs(overrides: Partial<typeof realFs> = {}) {
    const events: string[] = [];
    const names = new Map<number, string>();
    const fs = {
      ...realFs,
      openSync: ((path: realFs.PathLike, ...rest: unknown[]) => {
        const fd = (realFs.openSync as (...a: unknown[]) => number)(path, ...rest);
        names.set(fd, basename(String(path)));
        return fd;
      }) as typeof realFs.openSync,
      fsyncSync: (fd: number) => {
        events.push(`fsync ${names.get(fd)}`);
        realFs.fsyncSync(fd);
      },
      renameSync: (from: realFs.PathLike, to: realFs.PathLike) => {
        events.push(`rename ${basename(String(from))} -> ${basename(String(to))}`);
        realFs.renameSync(from, to);
      },
      ...overrides,
    };
    return { fs, events };
  }

  it('flushes the temp file before renaming it, and the folder after', () => {
    const { fs, events } = recordingFs();
    const { make, dir } = setup({ fs });
    const store = make();
    store.load();
    expect(store.put(json(edited(0, 'A_PERP')))).toEqual({ status: 200, rev: 1 });
    const flushTemp = events.indexOf('fsync workspace.tmp.json');
    const rename = events.indexOf('rename workspace.tmp.json -> workspace.json');
    const flushDir = events.lastIndexOf(`fsync ${basename(dir)}`);
    expect(flushTemp).toBeGreaterThanOrEqual(0);
    expect(rename).toBeGreaterThan(flushTemp);
    expect(flushDir).toBeGreaterThan(rename);
  });

  it('keeps the previous file itself as the backup, not a copy made in the same moment', () => {
    const { make, path } = setup();
    const store = make();
    store.load();
    store.put(json(edited(0, 'A_PERP')));
    const previous = statSync(path('workspace.json'), { bigint: true }).ino;
    store.put(json(edited(1, 'B_PERP')));
    expect(statSync(path('workspace.bak.json'), { bigint: true }).ino).toBe(previous);
    expect(readJson(path('workspace.bak.json'))).toMatchObject({ rev: 1, lists: [{ symbols: ['A_PERP'] }] });
  });

  it('copies and flushes the backup where the file system has no hard links', () => {
    const { fs, events } = recordingFs({
      linkSync: () => {
        throw Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' });
      },
    });
    const { make, path } = setup({ fs });
    const store = make();
    store.load();
    store.put(json(edited(0, 'A_PERP')));
    events.length = 0;
    expect(store.put(json(edited(1, 'B_PERP')))).toEqual({ status: 200, rev: 2 });
    expect(readJson(path('workspace.bak.json'))).toMatchObject({ rev: 1, lists: [{ symbols: ['A_PERP'] }] });
    expect(events.some((e) => /^fsync workspace\.bak/.test(e))).toBe(true);
  });

  it('does not back up a workspace.json that did not load', () => {
    const { make, path } = setup();
    const first = make();
    first.load();
    first.put(json(edited(0, 'A_PERP')));
    first.put(json(edited(1, 'B_PERP')));
    // workspace.json is now broken and cannot be moved aside at load (held open by a scanner).
    writeFileSync(path('workspace.json'), '{ broken');
    let loading = true;
    const fs = {
      ...realFs,
      renameSync: (from: realFs.PathLike, to: realFs.PathLike) => {
        if (loading) throw Object.assign(new Error('EBUSY: resource busy or locked, rename'), { code: 'EBUSY' });
        realFs.renameSync(from, to);
      },
    };
    const store = new WorkspaceStore({ dir: path(''), log: () => {}, newId: ids(), fs });
    store.load();
    loading = false;
    expect(store.get().lists[0]!.symbols).toEqual(['A_PERP']);
    expect(store.put(json(edited(1, 'C_PERP')))).toEqual({ status: 200, rev: 2 });
    expect(readJson(path('workspace.bak.json'))).toMatchObject({ rev: 1, lists: [{ symbols: ['A_PERP'] }] });
    expect(readJson(path('workspace.json'))).toMatchObject({ rev: 2, lists: [{ symbols: ['C_PERP'] }] });
  });
});
