import * as realFs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readOrSetAside, writeSafely } from './safeFile';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-safe-'));
  dirs.push(dir);
  return dir;
}
const NOW = Date.UTC(2026, 10, 17, 9, 5, 7);
const parseNumber = (raw: unknown) => (typeof (raw as { n?: unknown })?.n === 'number' ? { value: (raw as { n: number }).n } : { error: 'no n' });

describe('writeSafely', () => {
  it('writes through a temp file and keeps the previous file as the backup', () => {
    const dir = tempDir();
    writeSafely(realFs, dir, 'alerts.json', '{"n":1}', true);
    expect(readdirSync(dir)).toEqual(['alerts.json']);
    writeSafely(realFs, dir, 'alerts.json', '{"n":2}', true);
    expect(readFileSync(join(dir, 'alerts.json'), 'utf8')).toBe('{"n":2}');
    expect(readFileSync(join(dir, 'alerts.bak.json'), 'utf8')).toBe('{"n":1}');
    expect(existsSync(join(dir, 'alerts.tmp.json'))).toBe(false);
  });

  it('makes no backup when asked not to (a file that did not load)', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'alerts.json'), 'garbage');
    writeSafely(realFs, dir, 'alerts.json', '{"n":1}', false);
    expect(readdirSync(dir)).toEqual(['alerts.json']);
  });

  it('keeps the extension of other files', () => {
    const dir = tempDir();
    writeSafely(realFs, dir, 'alert-history.jsonl', 'a\n', true);
    writeSafely(realFs, dir, 'alert-history.jsonl', 'b\n', true);
    expect(readdirSync(dir).sort()).toEqual(['alert-history.bak.jsonl', 'alert-history.jsonl']);
  });

  it('retries a rename the system refuses for a moment', () => {
    const dir = tempDir();
    let refusals = 2;
    const fs = {
      ...realFs,
      renameSync: (from: realFs.PathLike, to: realFs.PathLike) => {
        if (refusals-- > 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        realFs.renameSync(from, to);
      },
    };
    writeSafely(fs, dir, 'alerts.json', '{"n":1}', true);
    expect(readFileSync(join(dir, 'alerts.json'), 'utf8')).toBe('{"n":1}');
  });
});

describe('readOrSetAside', () => {
  it('null when the file is missing; the value when it parses', () => {
    const dir = tempDir();
    expect(readOrSetAside(realFs, dir, 'alerts.json', parseNumber, NOW)).toBeNull();
    writeFileSync(join(dir, 'alerts.json'), '{"n":3}');
    expect(readOrSetAside(realFs, dir, 'alerts.json', parseNumber, NOW)).toEqual({ value: 3 });
  });

  it('sets a file that is not JSON aside, named with the time, and says why', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'alerts.json'), '{"n":');
    const result = readOrSetAside(realFs, dir, 'alerts.json', parseNumber, NOW);
    expect(result && 'problem' in result && result.problem).toMatch(/^alerts\.json could not be read \(.+\); set aside as alerts\.bad-20261117-090507\.json$/);
    expect(readdirSync(dir)).toEqual(['alerts.bad-20261117-090507.json']);
  });

  it('sets a file that does not validate aside too, with the validator’s reason', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'alerts.json'), '{"m":1}');
    expect(readOrSetAside(realFs, dir, 'alerts.json', parseNumber, NOW)).toEqual({ problem: 'alerts.json could not be read (no n); set aside as alerts.bad-20261117-090507.json' });
  });
});
