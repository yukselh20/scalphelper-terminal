import { defaultWorkspaceFile, validateWorkspaceFile, type WorkspaceFile } from '@scalphelper/shared';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';

type Fs = Pick<
  typeof nodeFs,
  'readFileSync' | 'renameSync' | 'copyFileSync' | 'linkSync' | 'unlinkSync' | 'mkdirSync' | 'existsSync' | 'openSync' | 'writeSync' | 'fsyncSync' | 'closeSync'
>;

export type PutResult = { status: 200; rev: number } | { status: 400; error: string } | { status: 409; file: WorkspaceFile } | { status: 500; error: string };

const FILE = 'workspace.json';
const BACKUP = 'workspace.bak.json';
const TEMP = 'workspace.tmp.json';
const BACKUP_TEMP = 'workspace.bak.tmp.json';
/** On Windows a virus scanner or the search indexer can hold the file open for a moment. */
const RENAME_RETRIES = 3;
const RENAME_RETRY_MS = 50;

const pad = (n: number) => String(n).padStart(2, '0');
/** yyyymmdd-hhmmss, UTC. */
function stamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;
}

const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The workspace file in DATA_DIR. Every accepted PUT is on disk before it is answered: written to a
 * temp file and flushed (fsync), the previous file kept as the backup, the temp file renamed over
 * the file, then the folder flushed so the rename itself is on disk. Windows does not let a program
 * flush a folder; there NTFS journals the rename, and the flushed data is what matters.
 *
 * The backup is the previous file itself (a hard link to it), whose data was flushed when it was
 * written, so a power cut right after a save cannot leave both files half-written. It is made only
 * from a file this store loaded or wrote, never from one that did not load.
 *
 * A PUT based on an older `rev` than the stored one is refused, so of two windows the first to
 * save wins and the other reloads.
 */
export class WorkspaceStore {
  private readonly fs: Fs;
  private readonly now: () => number;
  private current: WorkspaceFile;
  /** workspace.json on disk is a file that loaded, or that this store wrote. */
  private diskGood = false;

  constructor(private readonly opts: { dir: string; log(message: string): void; newId(): string; now?(): number; fs?: Fs }) {
    this.fs = opts.fs ?? nodeFs;
    this.now = opts.now ?? Date.now;
    this.current = defaultWorkspaceFile(opts.newId);
  }

  private path(name: string): string {
    return join(this.opts.dir, name);
  }

  /** Reads one file: missing, good, or bad (then renamed aside, and the reason returned). */
  private read(name: string): { file: WorkspaceFile } | { problem: string } | null {
    const path = this.path(name);
    if (!this.fs.existsSync(path)) return null;
    let reason: string;
    try {
      const result = validateWorkspaceFile(JSON.parse(this.fs.readFileSync(path, 'utf8')));
      if (result.ok) return { file: result.file };
      reason = result.error;
    } catch (err) {
      reason = (err as Error).message;
    }
    const aside = name.replace(/\.json$/, `.bad-${stamp(this.now())}.json`);
    try {
      this.fs.renameSync(path, this.path(aside));
    } catch (err) {
      return { problem: `${name} could not be read (${reason}) nor moved aside (${(err as Error).message})` };
    }
    return { problem: `${name} could not be read (${reason}); it was kept as ${aside}` };
  }

  /** workspace.json, else the backup, else the default (which is not written until the first save). */
  load(): void {
    const main = this.read(FILE);
    if (main && 'file' in main) {
      this.current = main.file;
      this.diskGood = true;
      return;
    }
    const backup = this.read(BACKUP);
    if (backup && 'file' in backup) {
      this.current = backup.file;
      if (main) this.opts.log(`Workspace: ${main.problem}. Using the backup ${BACKUP} (rev ${backup.file.rev}).`);
      return;
    }
    const problems = [main, backup].flatMap((r) => (r ? [r.problem] : []));
    if (problems.length > 0) this.opts.log(`Workspace: ${problems.join('; ')}. Starting from the default workspace.`);
  }

  get(): WorkspaceFile {
    return this.current;
  }

  put(raw: unknown): PutResult {
    const result = validateWorkspaceFile(raw);
    if (!result.ok) return { status: 400, error: result.error };
    if (result.file.rev !== this.current.rev) return { status: 409, file: this.current };
    const next: WorkspaceFile = { ...result.file, rev: this.current.rev + 1 };
    try {
      this.write(next);
    } catch (err) {
      this.opts.log(`Workspace: could not write ${FILE}: ${(err as Error).message}`);
      return { status: 500, error: 'The workspace could not be written to disk. It will be saved on the next try.' };
    }
    this.current = next;
    this.diskGood = true;
    return { status: 200, rev: next.rev };
  }

  /** Writes and flushes a file. */
  private writeFlushed(path: string, data: string | Uint8Array): void {
    const fd = this.fs.openSync(path, 'w');
    try {
      this.fs.writeSync(fd, data);
      this.fs.fsyncSync(fd);
    } finally {
      this.fs.closeSync(fd);
    }
  }

  private rename(from: string, to: string): void {
    for (let attempt = 0; ; attempt++) {
      try {
        this.fs.renameSync(from, to);
        return;
      } catch (err) {
        if (attempt >= RENAME_RETRIES) throw err;
        pause(RENAME_RETRY_MS);
      }
    }
  }

  /** The current workspace.json becomes the backup: the same file on disk where links work. */
  private backUp(target: string): void {
    const temp = this.path(BACKUP_TEMP);
    if (this.fs.existsSync(temp)) this.fs.unlinkSync(temp);
    try {
      this.fs.linkSync(target, temp);
    } catch {
      // No hard links on this file system (FAT, some network drives): a flushed copy.
      this.writeFlushed(temp, this.fs.readFileSync(target));
    }
    this.rename(temp, this.path(BACKUP));
  }

  /** Flushes the folder, so a rename in it is on disk. Not possible on Windows (EPERM). */
  private flushDir(): void {
    try {
      const fd = this.fs.openSync(this.opts.dir, 'r');
      try {
        this.fs.fsyncSync(fd);
      } finally {
        this.fs.closeSync(fd);
      }
    } catch {
      // see above
    }
  }

  private write(file: WorkspaceFile): void {
    this.fs.mkdirSync(this.opts.dir, { recursive: true });
    const temp = this.path(TEMP);
    const target = this.path(FILE);
    this.writeFlushed(temp, JSON.stringify(file));
    if (this.diskGood && this.fs.existsSync(target)) this.backUp(target);
    this.rename(temp, target);
    this.flushDir();
  }
}
