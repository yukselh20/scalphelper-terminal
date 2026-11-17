import { strFromU8, unzipSync } from 'fflate';

/** The text of a zip's one entry (every data.binance.vision zip holds a single CSV). */
export function unzipSingle(bytes: Uint8Array): string {
  const entries = Object.values(unzipSync(bytes));
  if (entries.length !== 1) throw new Error(`expected one zip entry, found ${entries.length}`);
  return strFromU8(entries[0]!);
}
