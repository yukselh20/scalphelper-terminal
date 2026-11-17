import { defaultWorkspaceFile, validateWorkspaceFile, type WorkspaceFile } from '@scalphelper/shared';
import * as nodeFs from 'node:fs';
import { readOrSetAside, writeSafely, type SafeFs } from './safeFile';

type Fs = SafeFs;

export type PutResult = { status: 200; rev: number } | { status: 400; error: string } | { status: 409; file: WorkspaceFile } | { status: 500; error: string };

const FILE = 'workspace.json';
const BACKUP = 'workspace.bak.json';

const parseFile = (raw: unknown): { value: WorkspaceFile } | { error: string } => {
  const result = validateWorkspaceFile(raw);
  return result.ok ? { value: result.file } : { error: result.error };
};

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

  /** Reads one file: missing, good, or bad (then renamed aside, and the reason returned). */
  private read(name: string): { file: WorkspaceFile } | { problem: string } | null {
    const result = readOrSetAside(this.fs, this.opts.dir, name, parseFile, this.now());
    return result && 'value' in result ? { file: result.value } : result;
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
      return { status: 500, error: 'the data folder could not be written to' };
    }
    this.current = next;
    this.diskGood = true;
    return { status: 200, rev: next.rev };
  }

  private write(file: WorkspaceFile): void {
    writeSafely(this.fs, this.opts.dir, FILE, JSON.stringify(file), this.diskGood);
  }
}
