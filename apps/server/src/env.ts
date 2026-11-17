import { readFileSync } from 'node:fs';

/**
 * Reads `KEY=value` lines from a `.env` file into `env`. A key already present in `env` is kept,
 * so real environment variables win. A missing file is not an error. Values are never logged.
 */
export function loadEnvFile(path: string, env: Record<string, string | undefined>): void {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim().replace(/^export\s+/, '');
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.at(-1) === value[0]) value = value.slice(1, -1);
    if (env[key] === undefined) env[key] = value;
  }
}
