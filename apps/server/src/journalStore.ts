import { JOURNAL, checkStopMove, lastStop, type FastContext, type HorizonResult, type PartCheck, type StopMove, type Touch, type Trade, type TradeContext, type TradeExit, type TradeHorizonId, type TradeResult, type TradeView } from '@scalphelper/shared';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { writeSafely, type SafeFs } from './safeFile';

const FILE = 'journal.jsonl';
const BACKUP = 'journal.bak.jsonl';
const BAD = 'journal.bad.jsonl';

export type JournalFs = SafeFs & Pick<typeof nodeFs, 'appendFileSync' | 'truncateSync' | 'statSync'>;

/** A manual close as asked, before it is checked. */
export interface CloseAsk {
  t: number;
  price: number;
  btc: number;
}

/** A void as asked. It counts from `t`, once the data shows no touch before it. */
export interface VoidAsk {
  t: number;
  reason: string;
}

/** The entry's own minute from the entry on, with its candle's close. */
export type EntryMinute = PartCheck & { close: number };

export type JournalEvent =
  | { type: 'open'; trade: Trade; fast: FastContext }
  | { type: 'context'; tradeId: string; context: TradeContext }
  /** The first touch of the stop or target seen live, saved at once. */
  | { type: 'touch'; tradeId: string; touch: Touch }
  | { type: 'entryMinute'; tradeId: string; minute: EntryMinute }
  | { type: 'stopMove'; tradeId: string; move: StopMove }
  | { type: 'closeAsk'; tradeId: string; ask: CloseAsk }
  | { type: 'exit'; tradeId: string; exit: TradeExit }
  | { type: 'result'; tradeId: string; result: TradeResult }
  | { type: 'horizon'; tradeId: string; horizon: TradeHorizonId; result: HorizonResult }
  | { type: 'voidAsk'; tradeId: string; ask: VoidAsk }
  /** The void that was asked for is granted. */
  | { type: 'void'; tradeId: string };

export interface JournalRecord {
  view: TradeView;
  touch: Touch | null;
  entryMinute: EntryMinute | null;
  closeAsk: CloseAsk | null;
  voidAsk: VoidAsk | null;
}

interface Line {
  id: string;
  n: number;
  text: string;
  event: JournalEvent;
}

/** A stop line counts only when it follows the rules at its place in the log; the live price then is not known here. */
function followsRules({ view, touch, closeAsk, voidAsk }: JournalRecord, move: StopMove): boolean {
  if (!isObject(move) || ![move.t, move.to].every(Number.isFinite) || move.to <= 0) return false;
  if (view.exit || touch || closeAsk || voidAsk || move.t < (view.stopMoves.at(-1)?.t ?? view.t)) return false;
  return move.from === lastStop(view) && checkStopMove(view, view.side === 'long' ? Infinity : 0, move.to) === null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function parseLine(text: string): Line | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw) || typeof raw.id !== 'string' || !Number.isInteger(raw.n) || typeof raw.type !== 'string') return null;
  if (raw.type === 'open') {
    const trade = raw.trade;
    if (!isObject(trade) || typeof trade.id !== 'string' || typeof trade.symbol !== 'string' || !Array.isArray(trade.tags) || !isObject(raw.fast)) return null;
    if (![trade.t, trade.entry, trade.btcEntry, trade.stop, trade.stopPct].every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
  } else if (typeof raw.tradeId !== 'string') return null;
  return { id: raw.id, n: raw.n as number, text, event: raw as unknown as JournalEvent };
}

interface Copy {
  text: string;
  lines: Map<string, Line>;
  bad: string[];
}

/**
 * The trade journal: an append-only log of events, written and flushed to `journal.jsonl` and then to
 * `journal.bak.jsonl`. A trade is what its events add up to, and the first event of a kind counts, so
 * nothing saved can be changed later. On start the two copies are merged by event id: a line damaged
 * in one is taken from the other.
 */
export class JournalStore {
  private readonly fs: JournalFs;
  private readonly records = new Map<string, JournalRecord>();
  private readonly listeners: ((rev: number) => void)[] = [];
  private readonly loadNotices: string[] = [];
  private backupError: string | null = null;
  /** Set when the files exist but cannot be read: nothing is written over them. */
  private blocked: string | null = null;
  private n = 0;
  private revision = 0;
  /** The file may end in the middle of a line: the next append starts on a new one. */
  private readonly torn = { [FILE]: false, [BACKUP]: false };

  constructor(private readonly opts: { dir: string; log(message: string): void; newId(): string; fs?: JournalFs }) {
    this.fs = opts.fs ?? nodeFs;
  }

  load(): void {
    const main = this.read(FILE);
    const backup = this.read(BACKUP);
    if (typeof main === 'string' || typeof backup === 'string') {
      this.blocked = `The journal could not be read: ${typeof main === 'string' ? main : (backup as string)}. No trade can be saved until the app is restarted.`;
      this.opts.log(this.blocked);
      if (typeof main === 'string' && typeof backup === 'string') return;
    }
    const a: Copy = typeof main === 'string' ? { text: '', lines: new Map(), bad: [] } : main;
    const b: Copy = typeof backup === 'string' ? { text: '', lines: new Map(), bad: [] } : backup;

    const merged = new Map([...b.lines, ...a.lines]);
    const lines = [...merged.values()].sort((x, y) => x.n - y.n);
    const differing = [...a.lines.values()].filter((line) => b.lines.has(line.id) && b.lines.get(line.id)!.text !== line.text).length;
    const onlyA = [...a.lines.keys()].filter((id) => !b.lines.has(id)).length;
    const onlyB = [...b.lines.keys()].filter((id) => !a.lines.has(id)).length;
    for (const line of lines) this.apply(line.event);
    this.n = lines.reduce((max, line) => Math.max(max, line.n), 0);
    if (this.blocked) return;

    const lost = Math.max(0, a.bad.length - onlyB, b.bad.length - onlyA);
    if (lost > 0) this.notice(`${lost} journal line${lost === 1 ? '' : 's'} could not be read in either copy; set aside in ${BAD}`);
    else if (a.bad.length + b.bad.length > 0) this.opts.log(`Journal: ${a.bad.length + b.bad.length} damaged line(s) recovered from the other copy`);
    if (differing > 0) this.notice(`${differing} journal line${differing === 1 ? ' differs' : 's differ'} between ${FILE} and ${BACKUP}: one was changed outside the app. ${FILE} is shown.`);

    const only = (count: number, bad: number, name: string) => {
      const extra = count - bad;
      if (extra > 0) this.notice(`${extra} journal line${extra === 1 ? ' was' : 's were'} only in ${name}: the other copy was not written, or one of them was changed outside the app. Both have ${extra === 1 ? 'it' : 'them'} now.`);
    };
    only(onlyA, b.bad.length, FILE);
    only(onlyB, a.bad.length, BACKUP);
    // Every line has the next number, so what was taken out of both copies leaves a hole.
    const gone = this.n - new Set(lines.map((line) => line.n)).size - lost;
    if (gone > 0) this.notice(`${gone} journal line${gone === 1 ? ' is' : 's are'} missing from both copies: removed outside the app.`);

    const whole = lines.map((line) => `${line.text}\n`).join('');
    this.torn[FILE] = a.text !== '' && !a.text.endsWith('\n');
    this.torn[BACKUP] = b.text !== '' && !b.text.endsWith('\n');
    // Copies that differ in content are both kept as they are: they are the evidence.
    if (differing > 0 || (a.text === whole && b.text === whole)) return;
    try {
      const bad = [...new Set([...a.bad, ...b.bad])];
      if (bad.length > 0) this.fs.appendFileSync(join(this.opts.dir, BAD), bad.map((line) => `${line}\n`).join(''));
      for (const [name, copy] of [[FILE, a], [BACKUP, b]] as const) {
        if (copy.text === whole) continue;
        writeSafely(this.fs, this.opts.dir, name, whole, false);
        this.torn[name] = false;
      }
    } catch (err) {
      this.notice(`The journal copies could not be repaired: ${(err as Error).message}`);
    }
  }

  /** Saves the event, then applies it. Throws, with nothing changed, when it cannot be saved. */
  append(event: JournalEvent): void {
    if (this.blocked) throw new Error(this.blocked);
    const text = JSON.stringify({ id: this.opts.newId(), n: this.n + 1, ...event });
    try {
      this.write(FILE, text);
    } catch (err) {
      this.opts.log(`Journal: not saved: ${(err as Error).message}`);
      throw new Error(`The journal could not be saved: ${(err as Error).message}`);
    }
    this.n++;
    try {
      this.write(BACKUP, text);
      // An earlier failed line is still missing there until the next start merges the copies.
    } catch (err) {
      this.backupError = `The journal's backup copy could not be written: ${(err as Error).message}`;
      this.opts.log(this.backupError);
    }
    this.apply(event);
    this.changed();
  }

  /** What a trade is waiting for, for the panel only: nothing is saved. */
  setWaiting(tradeId: string, waiting: string | null): void {
    const view = this.records.get(tradeId)?.view;
    if (!view || view.waiting === waiting) return;
    view.waiting = waiting;
    this.changed();
  }

  private changed(): void {
    this.revision++;
    for (const listener of this.listeners) listener(this.revision);
  }

  rev(): number {
    return this.revision;
  }

  /** Newest entry first. */
  trades(): TradeView[] {
    return [...this.records.values()].map((r) => r.view).sort((a, b) => b.t - a.t);
  }

  all(): JournalRecord[] {
    return [...this.records.values()];
  }

  get(tradeId: string): JournalRecord | null {
    return this.records.get(tradeId) ?? null;
  }

  onChange(cb: (rev: number) => void): void {
    this.listeners.push(cb);
  }

  notices(): string[] {
    return [...(this.blocked ? [this.blocked] : []), ...this.loadNotices, ...(this.backupError ? [this.backupError] : [])];
  }

  private notice(text: string): void {
    this.loadNotices.push(text);
    this.opts.log(`Journal: ${text}`);
  }

  /** The file's lines, or why it could not be read. A missing file is empty. */
  private read(name: string): Copy | string {
    const path = join(this.opts.dir, name);
    const copy: Copy = { text: '', lines: new Map(), bad: [] };
    if (!this.fs.existsSync(path)) return copy;
    try {
      copy.text = this.fs.readFileSync(path, 'utf8');
    } catch (err) {
      return `${name}: ${(err as Error).message}`;
    }
    for (const text of copy.text.split('\n')) {
      if (text.trim() === '') continue;
      const line = parseLine(text);
      if (!line) copy.bad.push(text);
      else if (!copy.lines.has(line.id)) copy.lines.set(line.id, line);
    }
    return copy;
  }

  private write(name: typeof FILE | typeof BACKUP, text: string): void {
    this.fs.mkdirSync(this.opts.dir, { recursive: true });
    const path = join(this.opts.dir, name);
    const size = this.fs.existsSync(path) ? this.fs.statSync(path).size : 0;
    const fd = this.fs.openSync(path, 'a');
    try {
      try {
        this.fs.writeFileSync(fd, `${this.torn[name] ? '\n' : ''}${text}\n`);
        this.fs.fsyncSync(fd);
      } finally {
        this.fs.closeSync(fd);
      }
    } catch (err) {
      this.takeBack(name, path, size);
      throw err;
    }
    this.torn[name] = false;
  }

  /** What was refused must not be there after a restart: the file is cut back to what it was. */
  private takeBack(name: typeof FILE | typeof BACKUP, path: string, size: number): void {
    try {
      this.fs.truncateSync(path, size);
    } catch (err) {
      this.torn[name] = true;
      if (name === BACKUP) return;
      this.blocked = `A trade or change that was refused may still be in ${FILE} (${(err as Error).message}). Nothing more can be saved until the app is restarted.`;
    }
  }

  private apply(event: JournalEvent): void {
    if (event.type === 'open') {
      if (this.records.has(event.trade.id)) return;
      const view: TradeView = { ...event.trade, stopMoves: [], fast: event.fast, context: null, closeAskedAt: null, voidAskedAt: null, waiting: null, exit: null, result: null, horizons: {}, void: null };
      this.records.set(event.trade.id, { view, touch: null, entryMinute: null, closeAsk: null, voidAsk: null });
      return;
    }
    const record = this.records.get(event.tradeId);
    if (!record) return;
    const { view } = record;
    switch (event.type) {
      case 'context':
        view.context ??= event.context;
        break;
      case 'touch':
        record.touch ??= event.touch;
        break;
      case 'entryMinute':
        record.entryMinute ??= event.minute;
        break;
      case 'stopMove':
        if (followsRules(record, event.move)) view.stopMoves.push(event.move);
        break;
      case 'closeAsk':
        record.closeAsk ??= event.ask;
        view.closeAskedAt ??= event.ask.t;
        break;
      case 'voidAsk':
        if (event.ask.t - view.t > JOURNAL.voidWindowMs || record.closeAsk || view.exit) break;
        record.voidAsk ??= event.ask;
        view.voidAskedAt ??= event.ask.t;
        break;
      case 'exit':
        view.exit ??= event.exit;
        break;
      case 'result':
        view.result ??= event.result;
        break;
      case 'horizon':
        view.horizons[event.horizon] ??= event.result;
        break;
      case 'void':
        // It is saved before any exit, so one that follows an exit breaks the rules.
        if (!record.voidAsk || view.exit) break;
        view.void ??= { ...record.voidAsk };
        break;
    }
  }
}
