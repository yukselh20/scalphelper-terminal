import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Loads a recorded Binance response from /fixtures. Test helper only. */
export function fixture<T = any>(name: string): T {
  const path = fileURLToPath(new URL(`../../../fixtures/${name}`, import.meta.url));
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}
