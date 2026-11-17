import {
  ALERT_LIMITS,
  SETUP_LONG_ID,
  SETUP_SHORT_ID,
  defaultSetupRules,
  parseAlertsExport,
  validateRule,
  type AlertRule,
} from '@scalphelper/shared';
import * as nodeFs from 'node:fs';
import { join } from 'node:path';
import { readOrSetAside, writeSafely, type SafeFs } from './safeFile';

const FILE = 'alerts.json';
const BACKUP = 'alerts.bak.json';
const SETUP_IDS = new Set([SETUP_LONG_ID, SETUP_SHORT_ID]);

export interface Cooldown {
  untilMs: number;
  /** Setup rules: the divergence of the firing that started this cooldown. */
  divKey?: string;
}
type Cooldowns = Record<string, Record<string, Cooldown>>;
/**
 * Setup rules' fired-state per rule and coin: the divKey of the coin's last all-five reading
 * (the scanner's `ARMED` when it was already true as the rule was switched on). No entry: the last reading
 * was not all five. Kept apart from cooldowns and never dropped when a cooldown ends.
 */
type Seen = Record<string, Record<string, string>>;
interface AlertsFile {
  version: 1;
  rev: number;
  rules: AlertRule[];
  cooldowns: Cooldowns;
  seen: Seen;
  ackSeq: number;
  /** The last history `seq` given out: the history counter, kept here so it survives a trimmed or lost history file. */
  lastSeq: number;
}
export type Ctx = { symbols: Set<string>; lists: Set<string> };
export type RuleResult = { status: 200; rule: AlertRule } | { status: 400; error: string } | { status: 404; error: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A rule loaded from our own file may name a coin delisted or a list deleted since: it is kept, and
 * its scope says "symbol no longer listed" / "list removed" when checked.
 */
function ownCtx(raw: unknown): Ctx {
  const scope = isObject(raw) && isObject(raw.scope) ? raw.scope : {};
  return { symbols: new Set(typeof scope.symbol === 'string' ? [scope.symbol] : []), lists: new Set(typeof scope.listId === 'string' ? [scope.listId] : []) };
}

function parseCooldowns(raw: unknown): Cooldowns {
  const out: Cooldowns = {};
  if (!isObject(raw)) return out;
  for (const [ruleId, bySymbol] of Object.entries(raw)) {
    if (!isObject(bySymbol)) continue;
    for (const [symbol, c] of Object.entries(bySymbol)) {
      if (!isObject(c) || !finite(c.untilMs)) continue;
      (out[ruleId] ??= {})[symbol] = { untilMs: c.untilMs, ...(typeof c.divKey === 'string' ? { divKey: c.divKey } : {}) };
    }
  }
  return out;
}

function parseSeen(raw: unknown, cooldowns: Cooldowns): Seen {
  const out: Seen = {};
  if (!isObject(raw)) {
    // A file from before the fired-state: the divKey of a setup cooldown is the last one fired.
    for (const ruleId of SETUP_IDS)
      for (const [symbol, c] of Object.entries(cooldowns[ruleId] ?? {})) if (c.divKey !== undefined) (out[ruleId] ??= {})[symbol] = c.divKey;
    return out;
  }
  for (const [ruleId, bySymbol] of Object.entries(raw)) {
    if (!isObject(bySymbol)) continue;
    for (const [symbol, key] of Object.entries(bySymbol)) if (typeof key === 'string') (out[ruleId] ??= {})[symbol] = key;
  }
  return out;
}

/**
 * The alert rules and their server-side state in `alerts.json`: rules, cooldowns per rule and coin
 * (with the divergence of a setup firing) and `ackSeq`, the last history entry the user has seen.
 * Rule changes and acks are written at once; cooldowns at most every `saveDelayMs`. Written the
 * same safe way as the workspace file.
 */
export class AlertStore {
  private readonly fs: SafeFs;
  private readonly now: () => number;
  private readonly saveDelayMs: number;
  private file: AlertsFile;
  private diskGood = false;
  private problem: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly listeners: ((rev: number) => void)[] = [];

  constructor(private readonly opts: { dir: string; log(message: string): void; newId(): string; now?(): number; fs?: SafeFs; saveDelayMs?: number }) {
    this.fs = opts.fs ?? nodeFs;
    this.now = opts.now ?? Date.now;
    this.saveDelayMs = opts.saveDelayMs ?? 10_000;
    this.file = this.defaults();
  }

  private defaults(): AlertsFile {
    return { version: 1, rev: 0, rules: defaultSetupRules(this.now()), cooldowns: {}, seen: {}, ackSeq: 0, lastSeq: 0 };
  }

  private parse = (raw: unknown): { value: AlertsFile } | { error: string } => {
    if (!isObject(raw) || raw.version !== 1) return { error: 'not an alerts file of version 1' };
    if (!Array.isArray(raw.rules)) return { error: 'no rules' };
    const rules: AlertRule[] = [];
    for (const item of raw.rules) {
      const result = validateRule(item, ownCtx(item));
      if (result.ok && result.rule.id !== '' && !rules.some((r) => r.id === result.rule.id)) rules.push(result.rule);
      else this.opts.log(`Alerts: a saved rule was dropped (${result.ok ? 'no id or a repeated id' : result.error})`);
    }
    // The setup rules always exist, at their defaults when missing.
    for (const setup of defaultSetupRules(this.now())) if (!rules.some((r) => r.id === setup.id)) rules.push(setup);
    const cooldowns = parseCooldowns(raw.cooldowns);
    return {
      value: {
        version: 1,
        rev: finite(raw.rev) ? raw.rev : 0,
        rules,
        cooldowns,
        seen: parseSeen(raw.seen, cooldowns),
        ackSeq: finite(raw.ackSeq) ? raw.ackSeq : 0,
        lastSeq: Math.max(finite(raw.lastSeq) ? raw.lastSeq : 0, finite(raw.ackSeq) ? raw.ackSeq : 0),
      },
    };
  };

  load(): void {
    const result = readOrSetAside(this.fs, this.opts.dir, FILE, this.parse, this.now());
    if (!result) return;
    if ('value' in result) {
      this.file = result.value;
      this.diskGood = true;
      return;
    }
    // The backup is the file before its last write: far better than the defaults.
    try {
      const backup = this.parse(JSON.parse(this.fs.readFileSync(join(this.opts.dir, BACKUP), 'utf8')));
      if ('value' in backup) {
        this.file = backup.value;
        this.problem = `${result.problem}, the backup ${BACKUP} loaded`;
        this.opts.log(this.problem);
        return;
      }
    } catch {
      // No readable backup: the defaults.
    }
    this.problem = `${result.problem}, defaults loaded`;
    this.opts.log(this.problem);
  }

  /** The sentence about an unreadable file found at start; null when it loaded. */
  loadProblem(): string | null {
    return this.problem;
  }

  rules(): AlertRule[] {
    return this.file.rules;
  }

  rev(): number {
    return this.file.rev;
  }

  onChange(cb: (rev: number) => void): void {
    this.listeners.push(cb);
  }

  private enabledCount(except?: string): number {
    return this.file.rules.filter((r) => r.enabled && r.id !== except).length;
  }

  create(raw: unknown, ctx: Ctx): RuleResult {
    const result = validateRule(raw, ctx);
    if (!result.ok) return { status: 400, error: result.error };
    if (result.rule.kind === 'setup') return { status: 400, error: 'the setup rules are built in: edit them instead' };
    if (result.rule.enabled && this.enabledCount() >= ALERT_LIMITS.enabledRules) return { status: 400, error: `${ALERT_LIMITS.enabledRules} alerts at most` };
    const rule = { ...result.rule, id: this.opts.newId(), createdAt: this.now() } as AlertRule;
    this.changeRules([...this.file.rules, rule]);
    return { status: 200, rule };
  }

  /** A setup rule may change `enabled`, `scope` and `params` (not its side), never `kind` or `id`. */
  replace(id: string, raw: unknown, ctx: Ctx): RuleResult {
    const old = this.file.rules.find((r) => r.id === id);
    if (!old) return { status: 404, error: 'no such alert' };
    const result = validateRule(raw, ctx);
    if (!result.ok) return { status: 400, error: result.error };
    const next = this.merged(old, result.rule);
    if ('error' in next) return { status: 400, error: next.error };
    if (next.rule.enabled && !old.enabled && this.enabledCount(id) >= ALERT_LIMITS.enabledRules) return { status: 400, error: `${ALERT_LIMITS.enabledRules} alerts at most` };
    this.changeRules(this.file.rules.map((r) => (r.id === id ? next.rule : r)));
    return { status: 200, rule: next.rule };
  }

  /** `incoming` replacing `old`: id and createdAt stay; switching on clears `firedAt`. */
  private merged(old: AlertRule, incoming: AlertRule): { rule: AlertRule } | { error: string } {
    if (incoming.kind !== old.kind) return { error: 'the kind of an alert cannot change' };
    if (old.kind === 'setup' && incoming.kind === 'setup' && incoming.params.side !== old.params.side) return { error: 'the side of a setup rule cannot change' };
    const rule = { ...incoming, id: old.id, createdAt: old.createdAt } as AlertRule;
    if (old.kind === 'setup') rule.name = old.name;
    if (rule.enabled) delete rule.firedAt;
    return { rule };
  }

  remove(id: string): 200 | 400 | 404 {
    if (SETUP_IDS.has(id)) return 400;
    if (!this.file.rules.some((r) => r.id === id)) return 404;
    const cooldowns = { ...this.file.cooldowns };
    delete cooldowns[id];
    const seen = { ...this.file.seen };
    delete seen[id];
    this.file = { ...this.file, cooldowns, seen };
    this.changeRules(this.file.rules.filter((r) => r.id !== id));
    return 200;
  }

  /**
   * Rules from an export file, each validated alone and merged by id. A setup rule replaces the
   * built-in one of its side; a rule without an id gets a new one. Cooldowns are never imported, so
   * imported rules arm silently.
   */
  importRules(raw: unknown, ctx: Ctx): { added: string[]; replaced: string[]; refused: { id?: string; error: string }[] } {
    const out = { added: [] as string[], replaced: [] as string[], refused: [] as { id?: string; error: string }[] };
    const parsed = parseAlertsExport(raw);
    if (!parsed.ok) {
      out.refused.push({ error: parsed.error });
      return out;
    }
    let rules = [...this.file.rules];
    for (const item of parsed.rules) {
      const givenId = isObject(item) && typeof item.id === 'string' ? item.id : undefined;
      const refuse = (error: string) => out.refused.push({ ...(givenId ? { id: givenId } : {}), error });
      const result = validateRule(item, ctx);
      if (!result.ok) {
        refuse(result.error);
        continue;
      }
      let id = result.rule.id;
      if (result.rule.kind === 'setup') id = result.rule.params.side === 'long' ? SETUP_LONG_ID : SETUP_SHORT_ID;
      const old = id === '' ? undefined : rules.find((r) => r.id === id);
      const enabledOthers = rules.filter((r) => r.enabled && r.id !== old?.id).length;
      if (result.rule.enabled && enabledOthers >= ALERT_LIMITS.enabledRules) {
        refuse(`${ALERT_LIMITS.enabledRules} alerts at most`);
        continue;
      }
      if (old) {
        const next = this.merged(old, result.rule);
        if ('error' in next) {
          refuse(next.error);
          continue;
        }
        // An imported one-shot that already fired stays off with its time.
        if (!result.rule.enabled && result.rule.firedAt !== undefined) next.rule.firedAt = result.rule.firedAt;
        rules = rules.map((r) => (r.id === old.id ? next.rule : r));
        out.replaced.push(old.id);
      } else {
        const rule = { ...result.rule, id: id === '' ? this.opts.newId() : id, createdAt: result.rule.createdAt || this.now() } as AlertRule;
        rules.push(rule);
        out.added.push(rule.id);
      }
    }
    if (out.added.length > 0 || out.replaced.length > 0) this.changeRules(rules);
    return out;
  }

  /** A one-shot rule fired: switched off with the time, so it stays in the panel, greyed. */
  markFired(id: string, t: number): void {
    if (!this.file.rules.some((r) => r.id === id)) return;
    this.changeRules(this.file.rules.map((r) => (r.id === id ? ({ ...r, enabled: false, firedAt: t } as AlertRule) : r)));
  }

  cooldown(ruleId: string, symbol: string): Cooldown | undefined {
    return this.file.cooldowns[ruleId]?.[symbol];
  }

  /** All saved cooldowns of a rule (for its status). */
  cooldownsOf(ruleId: string): Record<string, Cooldown> {
    return this.file.cooldowns[ruleId] ?? {};
  }

  setCooldown(ruleId: string, symbol: string, untilMs: number, divKey?: string): void {
    const bySymbol = { ...(this.file.cooldowns[ruleId] ?? {}), [symbol]: { untilMs, ...(divKey !== undefined ? { divKey } : {}) } };
    this.file = { ...this.file, cooldowns: { ...this.file.cooldowns, [ruleId]: bySymbol } };
    this.saveSoon();
  }

  /** A setup rule's fired-state of a coin (see `Seen`); undefined when its last reading was not all five. */
  seen(ruleId: string, symbol: string): string | undefined {
    return this.file.seen[ruleId]?.[symbol];
  }

  setSeen(ruleId: string, symbol: string, key: string | undefined): void {
    if (this.seen(ruleId, symbol) === key) return;
    const bySymbol = { ...(this.file.seen[ruleId] ?? {}) };
    if (key === undefined) delete bySymbol[symbol];
    else bySymbol[symbol] = key;
    this.file = { ...this.file, seen: { ...this.file.seen, [ruleId]: bySymbol } };
    this.saveSoon();
  }

  /** Forgets a rule's fired-state (the rule was switched off). */
  clearSeen(ruleId: string): void {
    if (Object.keys(this.file.seen[ruleId] ?? {}).length === 0) return;
    const seen = { ...this.file.seen };
    delete seen[ruleId];
    this.file = { ...this.file, seen };
    this.saveSoon();
  }

  private saveSoon(): void {
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.save();
      }, this.saveDelayMs);
      this.timer.unref?.();
    }
  }

  ackSeq(): number {
    return this.file.ackSeq;
  }

  lastSeq(): number {
    return this.file.lastSeq;
  }

  /** Written at once: a history number is never given out twice. */
  setLastSeq(seq: number): void {
    if (!finite(seq) || seq <= this.file.lastSeq) return;
    this.file = { ...this.file, lastSeq: seq };
    this.save();
  }

  /** Never beyond the newest history entry. */
  ack(seq: number): void {
    if (!finite(seq)) return;
    seq = Math.min(seq, this.file.lastSeq);
    if (seq <= this.file.ackSeq) return;
    this.file = { ...this.file, ackSeq: seq };
    this.save();
  }

  /** Writes pending cooldown changes now (shutdown). */
  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.save();
  }

  private changeRules(rules: AlertRule[]): void {
    this.file = { ...this.file, rules, rev: this.file.rev + 1 };
    this.save();
    for (const cb of this.listeners) cb(this.file.rev);
  }

  private save(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const now = this.now();
    const cooldowns: Cooldowns = {};
    for (const [ruleId, bySymbol] of Object.entries(this.file.cooldowns)) {
      if (!this.file.rules.some((r) => r.id === ruleId)) continue;
      const live = Object.entries(bySymbol).filter(([, c]) => c.untilMs > now);
      if (live.length > 0) cooldowns[ruleId] = Object.fromEntries(live);
    }
    const seen: Seen = {};
    for (const [ruleId, bySymbol] of Object.entries(this.file.seen)) if (this.file.rules.some((r) => r.id === ruleId) && Object.keys(bySymbol).length > 0) seen[ruleId] = bySymbol;
    this.file = { ...this.file, cooldowns, seen };
    try {
      writeSafely(this.fs, this.opts.dir, FILE, JSON.stringify(this.file), this.diskGood);
      this.diskGood = true;
    } catch (err) {
      this.opts.log(`Alerts: could not write ${FILE}: ${(err as Error).message}`);
    }
  }
}
