import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

interface Entry {
  s: 'ok' | 'missing';
  sha256?: string;
}

/**
 * The download cache: raw zips mirrored under `raw/<bucket key>`, and `manifest.json` saying which
 * keys are downloaded and verified (`ok`) or absent from the bucket (`missing`). A key marked `ok`
 * whose file is gone counts as unknown.
 */
export class Cache {
  private readonly entries: Record<string, Entry>;
  private dirty = false;

  constructor(readonly root: string) {
    const file = join(root, 'manifest.json');
    this.entries = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Entry>) : {};
  }

  rawPath(key: string): string {
    return join(this.root, 'raw', ...key.split('/'));
  }

  state(key: string): 'ok' | 'missing' | undefined {
    const e = this.entries[key];
    if (e?.s === 'ok' && !existsSync(this.rawPath(key))) return undefined;
    return e?.s;
  }

  mark(key: string, s: 'ok' | 'missing', sha256?: string): void {
    this.entries[key] = { s, ...(sha256 ? { sha256 } : {}) };
    this.dirty = true;
  }

  /** Writes a verified file: to a temporary name first, so a crash never leaves a half-written zip under its real name. */
  writeRaw(key: string, body: Uint8Array): void {
    const path = this.rawPath(key);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.part`, body);
    renameSync(`${path}.part`, path);
  }

  /** Keys recorded with state `s`. */
  keysIn(s: 'ok' | 'missing'): string[] {
    return Object.entries(this.entries)
      .filter(([, e]) => e.s === s)
      .map(([k]) => k);
  }

  save(): void {
    if (!this.dirty) return;
    mkdirSync(this.root, { recursive: true });
    const file = join(this.root, 'manifest.json');
    writeFileSync(`${file}.part`, JSON.stringify(this.entries));
    renameSync(`${file}.part`, file);
    this.dirty = false;
  }
}
