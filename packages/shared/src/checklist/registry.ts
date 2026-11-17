import { cleanParams } from '../indicators/registry';
import { depth } from './rows/depth';
import { crowdedSide } from './rows/crowdedSide';
import { rsiDiv, stochDiv } from './rows/divergence';
import { exposure } from './rows/exposure';
import { funding } from './rows/funding';
import { fundingTrend } from './rows/fundingTrend';
import { longShort, topTraders } from './rows/positioning';
import { priceOi } from './rows/priceOi';
import { trend } from './rows/trend';
import { volume } from './rows/volume';
import { needKey, type CheckData, type CheckDef, type CheckResult, type ChecklistRow, type Need } from './types';

import { missing } from './missing';

export { missing };

const DEFS: CheckDef[] = [volume, funding, fundingTrend, longShort, topTraders, crowdedSide, priceOi, exposure, depth, trend, rsiDiv, stochDiv];
const byId = new Map(DEFS.map((def) => [def.id, def]));

export function getCheck(defId: string): CheckDef | undefined {
  return byId.get(defId);
}

export function listChecks(): CheckDef[] {
  return [...DEFS];
}

/** The default rows, in order. Ids are fixed by position, so they stay stable while nothing is saved. */
const DEFAULT_ROWS: Omit<ChecklistRow, 'id'>[] = [
  { defId: 'volume', params: {} },
  { defId: 'funding', params: {} },
  { defId: 'fundingTrend', params: {} },
  { defId: 'longShort', params: {} },
  { defId: 'topTraders', params: {} },
  { defId: 'crowdedSide', params: { tf: '4h' } },
  { defId: 'priceOi', params: { tf: '4h' } },
  { defId: 'exposure', params: {} },
  { defId: 'depth', params: {} },
  { defId: 'trend', params: { tf: '4h' } },
  { defId: 'trend', params: { tf: '1d' } },
  { defId: 'rsiDiv', params: { tf: '4h' } },
  { defId: 'rsiDiv', params: { tf: '1d' } },
  { defId: 'stochDiv', params: { tf: '4h' } },
  { defId: 'stochDiv', params: { tf: '1d' } },
];

export function defaultChecklist(): ChecklistRow[] {
  return DEFAULT_ROWS.flatMap((row, i) => (byId.has(row.defId) ? [{ id: `default-${i}`, defId: row.defId, params: { ...row.params } }] : []));
}

/** Everything the rows read, each need once, in the order first asked for. */
export function checklistNeeds(rows: ChecklistRow[]): Need[] {
  const out = new Map<string, Need>();
  for (const row of rows) {
    const def = byId.get(row.defId);
    if (!def) continue;
    for (const need of def.needs(cleanParams(def, row.params))) if (!out.has(needKey(need))) out.set(needKey(need), need);
  }
  return [...out.values()];
}

export interface EvaluatedRow {
  id: string;
  defId: string;
  label: string;
  role: 'direction' | 'condition';
  voteGroup?: string;
  /** The definition is not known to this version of the app. */
  unavailable: boolean;
  result: CheckResult;
}

/** Counts are votes, not rows. */
export interface Lean {
  lean: 'long' | 'short' | 'mixed' | 'none';
  long: number;
  short: number;
  neutral: number;
}

/** A side leads by this many votes for a lean. */
const LEAD = 2;
/** Fewer votes than this is not enough data. */
const MIN_VOTES = 3;

/**
 * Votes, then the lean. A direction row without a group is one vote; rows sharing a group are one
 * vote together (long and short in one group make it neutral; all 'na' is no vote). Condition rows
 * never vote.
 */
export function leanOf(rows: EvaluatedRow[]): Lean {
  const votes: CheckResult['lean'][] = [];
  const groups = new Map<string, CheckResult['lean'][]>();
  for (const row of rows) {
    if (row.role !== 'direction') continue;
    if (row.voteGroup === undefined) votes.push(row.result.lean);
    else groups.set(row.voteGroup, [...(groups.get(row.voteGroup) ?? []), row.result.lean]);
  }
  for (const members of groups.values()) {
    const long = members.includes('long');
    const short = members.includes('short');
    if (long && short) votes.push('neutral');
    else if (long) votes.push('long');
    else if (short) votes.push('short');
    else if (members.includes('neutral')) votes.push('neutral');
  }
  const count = (lean: CheckResult['lean']) => votes.filter((v) => v === lean).length;
  const long = count('long');
  const short = count('short');
  const neutral = count('neutral');
  const lean = long + short + neutral < MIN_VOTES ? 'none' : long - short >= LEAD ? 'long' : short - long >= LEAD ? 'short' : 'mixed';
  return { lean, long, short, neutral };
}

/** Evaluates every row; never throws. Unknown rows are kept and shown as unavailable. */
export function evaluateChecklist(rows: ChecklistRow[], data: CheckData): { rows: EvaluatedRow[]; lean: Lean } {
  const evaluated = rows.map((row): EvaluatedRow => {
    const def = byId.get(row.defId);
    if (!def) return { id: row.id, defId: row.defId, label: row.defId, role: 'condition', unavailable: true, result: { lean: 'na', text: 'unavailable' } };
    const params = cleanParams(def, row.params);
    let result: CheckResult;
    try {
      result = def.evaluate(data, params);
    } catch {
      result = { lean: 'na', text: 'n/a · error' };
    }
    // Data that is held but whose last refresh failed: the row read earlier bars, so it says so.
    const failed = def.needs(params).find((need) => missing(data, need) === null && data.reasons[needKey(need)] !== undefined);
    if (failed && result.lean !== 'na') result = { ...result, text: `${result.text} · not updated (${data.reasons[needKey(failed)]})` };
    const voteGroup = def.voteGroup?.(params);
    return { id: row.id, defId: row.defId, label: def.label(params), role: def.role, ...(voteGroup !== undefined ? { voteGroup } : {}), unavailable: false, result };
  });
  return { rows: evaluated, lean: leanOf(evaluated) };
}
