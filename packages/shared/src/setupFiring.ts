import type { AlertCondition } from './alerts';
import type { Stage1Pick } from './alertSetup';

// The setup rules' firing decisions as pure steps, shared by the live scanner and the backtest so
// the two can never disagree: which coins are on the short list, and whether a coin's reading is a
// new event that fires.

/** Fired-state of a coin short-listed as its rule was switched on: its next all-five reading is already seen. */
export const SETUP_ARMED = '*';
/** Admissions to a short list are counted over this window. */
export const SETUP_ADMISSION_WINDOW_MS = 300_000;
/**
 * A long/short point counts as available this long after its timestamp (user's ruling,
 * 2026-11-20). The backtest reads a point at a check only from then on; the live setup scanner
 * asks for a new hourly point then.
 */
export const RATIO_POINT_LAG_MS = 300_000;

/**
 * Whether divergence `key` was confirmed after the `seen` one (its second pivot is later). With
 * oscillator "either", an older divergence of the other oscillator can show again when the younger
 * one is cancelled: that is not a new one.
 */
export function newerDivergence(seen: string, key: string): boolean {
  const pivot = (k: string) => Number(k.split(':')[2]);
  const before = pivot(seen);
  const after = pivot(key);
  return Number.isFinite(before) && Number.isFinite(after) && after > before;
}

export interface ShortlistState {
  /** Short-listed coins in admission order. */
  list: string[];
  /** Times of admissions within the admission window. */
  admitted: number[];
}

export interface ShortlistResult {
  state: ShortlistState;
  joined: string[];
  left: string[];
  /** Listed coins and picks with room whose daily condition is not known yet: the caller fetches their daily open. */
  needDaily: string[];
}

/**
 * One check of the short list. A listed coin leaves when it is no longer picked (conditions 1–2) or
 * its day turned the wrong colour (3); an unknown day keeps it. Picks join in gain-rank order while
 * the list has room and fewer than `cap` coins joined in the last 5 minutes. `cap` may be Infinity.
 */
export function shortlistStep(state: ShortlistState, picks: Stage1Pick[], dailyHeld: (symbol: string) => boolean | null, cap: number, now: number): ShortlistResult {
  const picked = new Set(picks.map((p) => p.symbol));
  const admitted = state.admitted.filter((t) => t > now - SETUP_ADMISSION_WINDOW_MS);
  const left: string[] = [];
  const list = state.list.filter((id) => {
    const stays = picked.has(id) && dailyHeld(id) !== false;
    if (!stays) left.push(id);
    return stays;
  });
  const joined: string[] = [];
  const needDaily: string[] = [];
  for (const pick of picks) {
    const listed = list.includes(pick.symbol);
    const room = list.length < cap && admitted.length < cap;
    if (!listed && !room) continue;
    const held = dailyHeld(pick.symbol);
    if (held === null) needDaily.push(pick.symbol);
    else if (!listed && held) {
      list.push(pick.symbol);
      admitted.push(now);
      joined.push(pick.symbol);
    }
  }
  return { state: { list, admitted }, joined, left, needDaily };
}

export interface EventInput {
  conditions: AlertCondition[];
  /** The holding divergence's key; null when there is none (or the condition is assumed). */
  divKey: string | null;
  /** The coin's fired-state: the divergence last seen with all five true, `SETUP_ARMED`, or undefined. */
  seen: string | undefined;
  /** The rule was switched on in this run's check: a first all-five reading is seen, not fired. */
  arming: boolean;
  cooldownUntil: number | undefined;
  cooldownMs: number;
  now: number;
}

export interface EventResult {
  seen: string | undefined;
  fire: boolean;
  /** Set only when the coin fires. */
  cooldownUntil?: number;
}

/**
 * The event rule. All five true is an event when the last reading had one false, or when the
 * divergence is a new one. An n/a condition leaves the state as it was, so a fetch that failed for
 * a moment is no new event. An event inside the cooldown is dropped and stays dropped: the state
 * moves on all the same.
 */
export function eventStep(input: EventInput): EventResult {
  const { conditions, seen, now } = input;
  if (conditions.some((c) => c.held === null)) return { seen, fire: false };
  const all = conditions.every((c) => c.held === true);
  const key = input.divKey ?? '';
  // The newest divergence seen is kept: an older one showing again does not replace it.
  const keep = seen !== undefined && seen !== SETUP_ARMED && !newerDivergence(seen, key);
  const next = all ? (keep ? seen : key) : undefined;
  if (!all) return { seen: next, fire: false };
  const isEvent = seen === undefined ? !input.arming : seen !== SETUP_ARMED && newerDivergence(seen, key);
  if (!isEvent) return { seen: next, fire: false };
  if (input.cooldownUntil !== undefined && now < input.cooldownUntil) return { seen: next, fire: false };
  return { seen: next, fire: true, cooldownUntil: now + input.cooldownMs };
}
