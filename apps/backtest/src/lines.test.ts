import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readLines, writeLines } from './lines';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function file(): string {
  const dir = mkdtempSync(join(tmpdir(), 'bt-lines-'));
  dirs.push(dir);
  return join(dir, 'x.txt');
}
// Condition texts hold multi-byte characters, as the real signals do.
const LINES = ['#8 of 135 · −3.4 %', '', 'plain', '€'.repeat(50), 'last'];

describe('writeLines', () => {
  it('writes the same bytes as one joined string, whatever the chunk size', () => {
    for (const chunk of [1, 7, 64, 1 << 20]) {
      const path = file();
      writeLines(path, LINES, chunk);
      expect(readFileSync(path, 'utf8')).toBe(`${LINES.join('\n')}\n`);
    }
  });

  it('no lines: an empty file', () => {
    const path = file();
    writeLines(path, []);
    expect(statSync(path).size).toBe(0);
  });

  it('puts earlier lines on disk while later ones are still being made', () => {
    const path = file();
    let sizeMidway = 0;
    function* lines() {
      for (let i = 0; i < 10; i++) yield 'x'.repeat(100);
      sizeMidway = statSync(path).size;
      yield 'end';
    }
    writeLines(path, lines(), 250);
    expect(sizeMidway).toBeGreaterThan(500);
  });
});

describe('readLines', () => {
  it('gives the lines back, with characters and lines split across chunks', () => {
    const path = file();
    writeLines(path, LINES);
    for (const chunk of [1, 2, 5, 64, 1 << 20]) expect([...readLines(path, chunk)]).toEqual(LINES);
  });

  it('a last line without a newline is still a line; an empty file has none', () => {
    const path = file();
    writeFileSync(path, 'a\nb');
    expect([...readLines(path, 1)]).toEqual(['a', 'b']);
    writeFileSync(path, '');
    expect([...readLines(path)]).toEqual([]);
  });
});
