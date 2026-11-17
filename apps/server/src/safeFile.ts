import type * as nodeFs from 'node:fs';
import { extname, join } from 'node:path';

export type SafeFs = Pick<
  typeof nodeFs,
  'readFileSync' | 'writeFileSync' | 'renameSync' | 'linkSync' | 'unlinkSync' | 'mkdirSync' | 'existsSync' | 'openSync' | 'fsyncSync' | 'closeSync'
>;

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

/** 'alerts.json' + 'tmp' → 'alerts.tmp.json'; 'alert-history.jsonl' + 'bak' → 'alert-history.bak.jsonl'. */
function sibling(name: string, tag: string): string {
  const ext = extname(name);
  return `${name.slice(0, name.length - ext.length)}.${tag}${ext}`;
}

/** Writes and flushes a file. */
function writeFlushed(fs: SafeFs, path: string, data: string | Uint8Array): void {
  const fd = fs.openSync(path, 'w');
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function rename(fs: SafeFs, from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (attempt >= RENAME_RETRIES) throw err;
      pause(RENAME_RETRY_MS);
    }
  }
}

/** The current file becomes the backup: the same file on disk where links work. */
function backUp(fs: SafeFs, dir: string, name: string): void {
  const temp = join(dir, sibling(name, 'bak.tmp'));
  if (fs.existsSync(temp)) fs.unlinkSync(temp);
  const target = join(dir, name);
  try {
    fs.linkSync(target, temp);
  } catch {
    // No hard links on this file system (FAT, some network drives): a flushed copy.
    writeFlushed(fs, temp, fs.readFileSync(target));
  }
  rename(fs, temp, join(dir, sibling(name, 'bak')));
}

/** Flushes the folder, so a rename in it is on disk. Not possible on Windows (EPERM). */
function flushDir(fs: SafeFs, dir: string): void {
  try {
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // see above
  }
}

/**
 * Replaces `dir/name` so that a crash at any moment leaves a whole file: written to a temp file and
 * flushed, the previous file kept as the backup `<base>.bak<ext>` (a hard link, its data flushed
 * when it was written), the temp file renamed over the file, then the folder flushed. `backup`:
 * only for a file that loaded or was written by us, never one that did not load.
 */
export function writeSafely(fs: SafeFs, dir: string, name: string, text: string, backup = true): void {
  fs.mkdirSync(dir, { recursive: true });
  const temp = join(dir, sibling(name, 'tmp'));
  const target = join(dir, name);
  writeFlushed(fs, temp, text);
  if (backup && fs.existsSync(target)) backUp(fs, dir, name);
  rename(fs, temp, target);
  flushDir(fs, dir);
}

/**
 * Reads a JSON file: null when missing, the parsed value, or (when it is not JSON or `parse`
 * refuses it) the file renamed `<base>.bad-<yyyymmdd-hhmmss><ext>` and a sentence saying so.
 */
export function readOrSetAside<T>(
  fs: SafeFs,
  dir: string,
  name: string,
  parse: (raw: unknown) => { value: T } | { error: string },
  now: number,
): { value: T } | { problem: string } | null {
  const path = join(dir, name);
  if (!fs.existsSync(path)) return null;
  let reason: string;
  try {
    const result = parse(JSON.parse(fs.readFileSync(path, 'utf8')));
    if ('value' in result) return { value: result.value };
    reason = result.error;
  } catch (err) {
    reason = (err as Error).message;
  }
  const aside = sibling(name, `bad-${stamp(now)}`);
  try {
    fs.renameSync(path, join(dir, aside));
  } catch (err) {
    return { problem: `${name} could not be read (${reason}) nor moved aside (${(err as Error).message})` };
  }
  return { problem: `${name} could not be read (${reason}); set aside as ${aside}` };
}
