import { ALERT_LIMITS, type AlertEntry } from '@scalphelper/shared';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { writeSafely, type SafeFs } from './safeFile';

export type HistoryFs = SafeFs & Pick<typeof nodeFs, 'appendFileSync'>;

const FILE = 'alert-history.jsonl';
const DAY = 86_400_000;
const TRIM_EVERY_MS = 3_600_000;
const PAGE = 100;

/** The history counter, saved with the alert rules (`AlertStore`). */
export interface SeqCounter {
  lastSeq(): number;
  setLastSeq(seq: number): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function asEntry(raw: unknown): AlertEntry | null {
  if (!isObject(raw)) return null;
  const { seq, t, ruleId, ruleName, kind, symbol, title, silent, delivered, conditions } = raw;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || typeof t !== 'number' || !Number.isFinite(t)) return null;
  if (typeof ruleId !== 'string' || typeof ruleName !== 'string' || typeof kind !== 'string' || typeof symbol !== 'string' || typeof title !== 'string') return null;
  if (typeof silent !== 'boolean' || typeof delivered !== 'boolean') return null;
  if (conditions !== undefined && !Array.isArray(conditions)) return null;
  return raw as unknown as AlertEntry;
}

/**
 * The alert history in `alert-history.jsonl`: one JSON line per entry, appended as alerts fire.
 * `seq` increases by one per entry, from a counter saved in alerts.json (and never below the largest
 * loaded), so a trimmed, lost or cut-short file never makes numbers repeat. Trimmed to the newest
 * 2,000 entries of the last 30 days at start and hourly, by rewriting the file safely. A line that
 * does not parse (a crash mid-append) is skipped.
 */
export class AlertHistory {
  private readonly fs: HistoryFs;
  private readonly now: () => number;
  /** Oldest first. */
  private entries: AlertEntry[] = [];
  private seq = 0;
  private error: string | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly opts: { dir: string; log(message: string): void; counter: SeqCounter; now?(): number; fs?: HistoryFs }) {
    this.fs = opts.fs ?? nodeFs;
    this.now = opts.now ?? Date.now;
  }

  private get path(): string {
    return join(this.opts.dir, FILE);
  }

  load(): void {
    this.seq = this.opts.counter.lastSeq();
    if (!this.fs.existsSync(this.path)) return;
    let text: string;
    try {
      text = this.fs.readFileSync(this.path, 'utf8');
    } catch (err) {
      this.opts.log(`Alerts: history could not be read: ${(err as Error).message}`);
      return;
    }
    let bad = 0;
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      let found: AlertEntry | null = null;
      try {
        found = asEntry(JSON.parse(line));
      } catch {
        found = null;
      }
      if (found) this.entries.push(found);
      else bad++;
    }
    this.entries.sort((a, b) => a.seq - b.seq);
    this.seq = this.entries.reduce((max, e) => Math.max(max, e.seq), this.seq);
    if (bad > 0) this.opts.log(`${FILE}: ${bad} unreadable line${bad === 1 ? '' : 's'} skipped`);
    // A broken or unterminated last line would swallow the next append: rewrite the good lines.
    if (bad > 0 || (text !== '' && !text.endsWith('\n'))) this.rewrite();
  }

  /** Gives the entry the next `seq` and appends it. A failed write is logged; the entry is still returned. */
  append(entry: Omit<AlertEntry, 'seq'>): AlertEntry {
    const full = { ...entry, seq: ++this.seq } as AlertEntry;
    this.opts.counter.setLastSeq(this.seq);
    this.entries.push(full);
    try {
      this.fs.mkdirSync(this.opts.dir, { recursive: true });
      this.fs.appendFileSync(this.path, `${JSON.stringify(full)}\n`);
      this.error = null;
    } catch (err) {
      const message = (err as Error).message;
      this.opts.log(`Alerts: history could not be saved: ${message}`);
      this.error = `alert history could not be saved: ${message}`;
    }
    return full;
  }

  /** The last append error, until an append succeeds. */
  writeError(): string | null {
    return this.error;
  }

  /** Newest first, entries with `seq < before`. */
  page(before?: number, limit = PAGE): AlertEntry[] {
    const out: AlertEntry[] = [];
    for (let i = this.entries.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.entries[i]!;
      if (before === undefined || e.seq < before) out.push(e);
    }
    return out;
  }

  /** What fired while no window was connected and the user has not seen, oldest first. */
  missed(ackSeq: number): AlertEntry[] {
    return this.entries.filter((e) => !e.delivered && !e.silent && e.seq > ackSeq);
  }

  trim(): void {
    const from = this.now() - ALERT_LIMITS.historyDays * DAY;
    const kept = this.entries.filter((e) => e.t >= from).slice(-ALERT_LIMITS.historyEntries);
    if (kept.length === this.entries.length) return;
    this.entries = kept;
    this.rewrite();
  }

  private rewrite(): void {
    try {
      writeSafely(this.fs, this.opts.dir, FILE, this.entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
    } catch (err) {
      this.opts.log(`Alerts: history could not be rewritten: ${(err as Error).message}`);
    }
  }

  start(): void {
    this.trim();
    this.timer = setInterval(() => this.trim(), TRIM_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
