import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnvFile } from './env';

function envFile(text: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'scalphelper-env-'));
  const path = join(dir, '.env');
  writeFileSync(path, text);
  return path;
}

describe('loadEnvFile', () => {
  it('sets plain and quoted values', () => {
    const env: Record<string, string | undefined> = {};
    loadEnvFile(envFile('A=1\nB="two"\n'), env);
    expect(env).toEqual({ A: '1', B: 'two' });
  });

  it('keeps a value already in the environment', () => {
    const env: Record<string, string | undefined> = { A: 'real' };
    loadEnvFile(envFile('A=1\n'), env);
    expect(env.A).toBe('real');
  });

  it('does nothing for a missing file', () => {
    const env: Record<string, string | undefined> = {};
    expect(() => loadEnvFile(join(tmpdir(), 'no-such-dir-scalphelper', '.env'), env)).not.toThrow();
    expect(env).toEqual({});
  });

  it('skips comments and blank lines', () => {
    const env: Record<string, string | undefined> = {};
    loadEnvFile(envFile('# comment\n\nA=1\r\n  # another\n'), env);
    expect(env).toEqual({ A: '1' });
  });
});
