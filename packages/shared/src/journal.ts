import type { Lean } from './checklist/registry';
import type { CheckResult } from './checklist/types';
import type { FundingSample } from './overview';
import type { Candle } from './types';

// The trade journal's rules, shared by server and browser: what a trade is, when it ends and what it
// made. Pure: prices, candles and funding in, results out.

const MIN = 60_000;
const HOUR = 60 * MIN;

export const JOURNAL = {
  /** Percent, both sides together: fee 0.05 and slippage 0.02 per side, as in the backtest. */
  costPct: 0.14,
  holdMs: 24 * HOUR,
  voidWindowMs: 5 * MIN,
  /** Stop distance from the entry, percent. */
  minStopPct: 0.3,
  maxStopPct: 50,
  tags: 8,
  tagLength: 24,
  noteLength: 280,
} as const;

export type TradeSide = 'long' | 'short';
export type TradeMode = 'real' | 'paper';
export type Confidence = 1 | 2 | 3;

export const TRADE_HORIZONS = [
  { id: '1h', min: 60 },
  { id: '4h', min: 240 },
  { id: '24h', min: 1440 },
] as const;
export type TradeHorizonId = (typeof TRADE_HORIZONS)[number]['id'];

/** Offered in the form; the user may type others. */
export const TRADE_TAGS = ['OI', 'funding', 'crowd', 'divergence', 'volume', 'trend', 'level', 'order book', 'news'];

/** What the browser sends. Time and price are the server's. */
export interface TradeInput {
  /** Made when the form opens, so a repeated save is the same trade. */
  id: string;
  symbol: string;
  side: TradeSide;
  mode: TradeMode;
  stop: number;
  target: number | null;
  tags: string[];
  note: string;
  confidence: Confidence;
  /** The alert history entry it was logged from. */
  alertSeq?: number;
}

/** Locked on save. `t` unix ms, Binance's time as every stamp here. */
export interface Trade extends TradeInput {
  t: number;
  entry: number;
  btcEntry: number;
  stopPct: number;
}

/** What was in memory at the entry. Percent values. */
export interface FastContext {
  fundingPct: number | null;
  fundingHours: number | null;
  /** Open interest change over the watchlist's window. */
  oiChgPct: number | null;
  oiWindowMin: number;
  chgPct: number | null;
  volUsd: number | null;
  /** By 24h USD volume among the coins of the same kind. */
  volRank: { position: number; of: number; kind: 'crypto' | 'tradfi' } | null;
  btcChgPct: number | null;
  book: { bidPct: number; bandPct: number; source: '60 s average' | 'single snapshot' } | null;
}

export type ContextReading = Pick<CheckResult, 'lean' | 'text'>;

/** The full context. A part that could not be read is null and `missing` says why. */
export interface TradeContext extends FastContext {
  /** Percent of accounts long, and the share of the 7 days' hourly points at or below it. */
  longShort: { longPct: number; percentile: number } | null;
  rsiDiv4h: ContextReading;
  rsiDiv1d: ContextReading;
  stochDiv4h: ContextReading;
  stochDiv1d: ContextReading;
  btcTrend4h: ContextReading;
  btcTrend1d: ContextReading;
  checklist: { lean: Lean; rows: { label: string; lean: CheckResult['lean']; text: string }[] } | null;
  missing: Record<string, string>;
  sealedAt: number;
}

export interface TradeExit {
  kind: 'stop' | 'target' | 'time' | 'manual' | 'delisted';
  t: number;
  price: number;
  /** Best and worst move for the side until the exit, percent of the entry. */
  bestPct: number;
  worstPct: number;
  /** Part of a minute could not be checked any more, so the stop was assumed or a target may be missed. */
  partial: boolean;
}

export interface TradeResult {
  fundingPct: number;
  netPct: number;
  r: number;
  /** BTC's return over the same window, signed by the trade's side. No cost, no funding. */
  btcPct: number;
}

export interface HorizonResult {
  price: number;
  fundingPct: number;
  netPct: number;
}

/** One tightening of the stop. `t`: the click. */
export interface StopMove {
  t: number;
  from: number;
  to: number;
}

/** A trade with everything known about it so far. */
export interface TradeView extends Trade {
  /** In time order. `stop` stays the original one, which R is measured by. */
  stopMoves: StopMove[];
  fast: FastContext;
  context: TradeContext | null;
  /** A manual close that is still being checked against the candles before it. */
  closeAskedAt: number | null;
  /** A void was asked for then; it is granted once the data shows no touch before it. */
  voidAskedAt: number | null;
  /** What it is waiting for: due data that Binance has not given yet. Not saved. */
  waiting: string | null;
  exit: TradeExit | null;
  /** null until the exit's funding and BTC price are read. */
  result: TradeResult | null;
  horizons: Partial<Record<TradeHorizonId, HorizonResult>>;
  void: { t: number; reason: string } | null;
}

export interface JournalReply {
  rev: number;
  /** Binance's time at the answer; null when not known. */
  now: number | null;
  trades: TradeView[];
  notices: string[];
}

export const dirOf = (side: TradeSide) => (side === 'long' ? 1 : -1);
const round6 = (value: number) => Number(value.toFixed(6));
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Checks the shape only; the stop is checked against the live price by `checkStop`. */
export function validateTradeInput(raw: unknown): { ok: true; value: TradeInput } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  if (!isObject(raw)) return no('A trade must be an object');
  if (typeof raw.id !== 'string' || !/^[\w-]{8,64}$/.test(raw.id)) return no('id: 8 to 64 letters, digits, - or _');
  if (typeof raw.symbol !== 'string' || raw.symbol === '') return no('symbol: missing');
  if (raw.side !== 'long' && raw.side !== 'short') return no('side: long or short');
  if (raw.mode !== 'real' && raw.mode !== 'paper') return no('mode: real or paper');
  if (!positive(raw.stop)) return no('A stop price is needed');
  if (raw.target !== undefined && raw.target !== null && !positive(raw.target)) return no('The target must be a price above zero');
  if (!Array.isArray(raw.tags)) return no('tags: a list');
  const tags: string[] = [];
  for (const tag of raw.tags) {
    if (typeof tag !== 'string') return no('tags: text only');
    const text = tag.trim();
    if (text === '') continue;
    if (text.length > JOURNAL.tagLength) return no(`A tag has at most ${JOURNAL.tagLength} characters`);
    if (!tags.some((t) => t.toLowerCase() === text.toLowerCase())) tags.push(text);
  }
  if (tags.length === 0) return no('Pick at least one tag');
  if (tags.length > JOURNAL.tags) return no(`At most ${JOURNAL.tags} tags`);
  if (raw.note !== undefined && typeof raw.note !== 'string') return no('note: text only');
  const note = ((raw.note as string | undefined) ?? '').trim();
  if (note.length > JOURNAL.noteLength) return no(`The note has at most ${JOURNAL.noteLength} characters`);
  if (raw.confidence !== 1 && raw.confidence !== 2 && raw.confidence !== 3) return no('Pick a confidence of 1, 2 or 3');
  if (raw.alertSeq !== undefined && !Number.isInteger(raw.alertSeq)) return no('alertSeq: a whole number');
  return {
    ok: true,
    value: {
      id: raw.id,
      symbol: raw.symbol,
      side: raw.side,
      mode: raw.mode,
      stop: raw.stop,
      target: (raw.target as number | null | undefined) ?? null,
      tags,
      note,
      confidence: raw.confidence,
      ...(raw.alertSeq !== undefined ? { alertSeq: raw.alertSeq as number } : {}),
    },
  };
}

/** Distance of the stop on the losing side, percent of the entry; negative on the wrong side. */
export const stopPctOf = (side: TradeSide, entry: number, stop: number) => round6(dirOf(side) * (1 - stop / entry) * 100);

/** Why this stop and target cannot be used at this entry, or null. */
export function checkStop(side: TradeSide, entry: number, stop: number, target: number | null): string | null {
  const pct = stopPctOf(side, entry, stop);
  if (pct <= 0) return `The stop of a ${side} must be ${side === 'long' ? 'below' : 'above'} the price (${entry})`;
  if (pct < JOURNAL.minStopPct) return `The stop is ${pct.toFixed(2)} % away; it must be at least ${JOURNAL.minStopPct} %`;
  if (pct > JOURNAL.maxStopPct) return `The stop is ${pct.toFixed(0)} % away; at most ${JOURNAL.maxStopPct} %`;
  if (target !== null && dirOf(side) * (target - entry) <= 0) return `The target of a ${side} must be ${side === 'long' ? 'above' : 'below'} the price (${entry})`;
  return null;
}

type Stops = Pick<Trade, 'stop'> & { stopMoves?: StopMove[] };

/** The last stop set. It may not be in force yet. */
export const lastStop = (trade: Stops) => trade.stopMoves?.at(-1)?.to ?? trade.stop;

/** From when a moved stop holds: the minute after the move, so that whole candles decide. */
const holdsFrom = (move: StopMove) => minuteOf(move.t) + MIN;

/** The stop in force at `ms`. */
export const stopAt = (trade: Stops, ms: number) => trade.stopMoves?.findLast((move) => holdsFrom(move) <= ms)?.to ?? trade.stop;

/** The moves that ever held: not those of the very minute in which the trade ended, or after it. */
export const movesInForce = ({ stopMoves, exit }: Pick<TradeView, 'stopMoves' | 'exit'>) => stopMoves.filter((move) => exit === null || holdsFrom(move) <= exit.t);

/** Why the stop cannot be moved to `to` at this price, or null. */
export function checkStopMove(trade: Stops & Pick<Trade, 'side'>, price: number, to: number): string | null {
  const dir = dirOf(trade.side);
  const stop = lastStop(trade);
  if (to === stop) return `The stop is already at ${stop}`;
  if (dir * (to - stop) < 0) return `The stop of a ${trade.side} can only be moved ${dir > 0 ? 'up' : 'down'}, from ${stop}`;
  if (dir * (price - to) <= 0) return `The stop of a ${trade.side} must be ${dir > 0 ? 'below' : 'above'} the price (${price})`;
  return null;
}

export interface MinuteTrade {
  t: number;
  price: number;
}

/** The stop or target seen touched by the live price. */
export interface Touch {
  kind: 'stop' | 'target';
  t: number;
}

/** What happened in the part of a minute that lies inside a trade. */
export interface PartCheck {
  /** The prices up to a touch; null when not known. */
  hi: number | null;
  lo: number | null;
  touch: Touch['kind'] | null;
  /** The trades of the minute were not to be had any more, and its candle leaves it open. */
  partial: boolean;
}

/** How far a trade has been followed. */
export interface Walk {
  readonly trade: Pick<Trade, 'side' | 'entry' | 'stop' | 'target' | 't'> & { stopMoves?: StopMove[] };
  readonly endMs: number;
  /** Open time of the first candle not looked at yet. */
  nextMs: number;
  bestPct: number;
  worstPct: number;
  partial: boolean;
  /** The last close walked; the entry before the first. */
  last: number;
  exit: TradeExit | null;
}

export const minuteOf = (ms: number) => Math.floor(ms / MIN) * MIN;

export function startWalk(trade: Walk['trade']): Walk {
  return { trade, endMs: trade.t + JOURNAL.holdMs, nextMs: minuteOf(trade.t) + MIN, bestPct: 0, worstPct: 0, partial: false, last: trade.entry, exit: null };
}

const movePct = (walk: Walk, price: number) => dirOf(walk.trade.side) * (price / walk.trade.entry - 1) * 100;
/** Beyond the stop in force at `t`. */
export const beyondStop = (trade: Walk['trade'], price: number, t: number) => dirOf(trade.side) * (price - stopAt(trade, t)) <= 0;
export const beyondTarget = (trade: Walk['trade'], price: number) => trade.target !== null && (trade.side === 'long' ? price >= trade.target : price <= trade.target);

function end(walk: Walk, kind: TradeExit['kind'], t: number, price: number): void {
  const move = movePct(walk, price);
  walk.exit = { kind, t, price, bestPct: Math.max(walk.bestPct, move), worstPct: Math.min(walk.worstPct, move), partial: walk.partial };
}

/** One span of prices, stop first. `open`: the first price, for a gap through the stop. */
function step(walk: Walk, hi: number, lo: number, t: number, open?: number): boolean {
  const [good, bad] = walk.trade.side === 'long' ? [hi, lo] : [lo, hi];
  if (beyondStop(walk.trade, bad, t)) {
    // The order inside the span is unknown: its favourable extreme is not counted.
    end(walk, 'stop', t, open !== undefined && beyondStop(walk.trade, open, t) ? open : stopAt(walk.trade, t));
    return true;
  }
  walk.worstPct = Math.min(walk.worstPct, movePct(walk, bad));
  if (beyondTarget(walk.trade, good)) {
    end(walk, 'target', t, walk.trade.target!);
    return true;
  }
  walk.bestPct = Math.max(walk.bestPct, movePct(walk, good));
  return false;
}

/**
 * The entry's minute from the entry on, or the closing minute up to the close: its candle also holds
 * prices from outside the trade, so the single trades decide, the first touch counts. Without them
 * (`trades` null) a touch that was seen counts, else a stop the candle reached is assumed.
 */
export function checkPart(trade: Walk['trade'], part: { from: number; to: number }, candle: Candle, trades: MinuteTrade[] | null, seen: Touch | null): PartCheck {
  const inside = (t: number) => t >= part.from && t <= part.to;
  if (trades === null) {
    const [good, bad] = trade.side === 'long' ? [candle.h, candle.l] : [candle.l, candle.h];
    const stop = beyondStop(trade, bad, part.from);
    const touch = seen && inside(seen.t) ? seen.kind : stop ? 'stop' : null;
    return { hi: null, lo: null, touch, partial: stop || beyondTarget(trade, good) };
  }
  let hi: number | null = null;
  let lo: number | null = null;
  for (const { t, price } of trades) {
    if (!inside(t)) continue;
    const touch = beyondStop(trade, price, t) ? 'stop' : beyondTarget(trade, price) ? 'target' : null;
    if (touch) return { hi, lo, touch, partial: false };
    hi = Math.max(hi ?? price, price);
    lo = Math.min(lo ?? price, price);
  }
  return { hi, lo, touch: null, partial: false };
}

/** Takes a checked part of a minute into the walk. `t`: when a touch counts as the exit. */
export function walkPart(walk: Walk, part: PartCheck, t: number): void {
  if (walk.exit) return;
  if (part.partial) walk.partial = true;
  for (const price of [part.hi, part.lo]) {
    if (price === null) continue;
    walk.bestPct = Math.max(walk.bestPct, movePct(walk, price));
    walk.worstPct = Math.min(walk.worstPct, movePct(walk, price));
  }
  if (part.touch) end(walk, part.touch, t, part.touch === 'stop' ? stopAt(walk.trade, t) : walk.trade.target!);
}

/**
 * Closed 1m candles in time order. Candles already looked at are skipped; at a missing one the walk
 * stops and waits for it, so nothing is decided over a hole. Once every candle inside the 24 h was
 * walked the trade ends at the last close; for a coin delisted before that, at the last one before
 * its delisting. `beforeMs`: only candles that open before it, for a trade that ended by hand.
 */
export function walkBars(walk: Walk, bars: Candle[], opts: { delistedAt?: number | null; beforeMs?: number } = {}): void {
  const gone = opts.delistedAt != null && opts.delistedAt < walk.endMs;
  const endMs = gone ? opts.delistedAt! : walk.endMs;
  const beforeMs = opts.beforeMs ?? Infinity;
  const over = () => walk.nextMs + MIN > endMs;
  for (const bar of bars) {
    if (walk.exit || walk.nextMs >= beforeMs || over()) break;
    const openMs = bar.t * 1000;
    if (openMs < walk.nextMs) continue;
    if (openMs > walk.nextMs) return;
    walk.nextMs = openMs + MIN;
    // The last millisecond of the candle, so a settlement at the next full hour is not counted.
    if (step(walk, bar.h, bar.l, openMs + MIN - 1, bar.o)) return;
    walk.last = bar.c;
  }
  if (!walk.exit && walk.nextMs < beforeMs && over()) end(walk, gone ? 'delisted' : 'time', gone ? walk.nextMs - 1 : walk.endMs, walk.last);
}

/** Closed by hand at a live price, after everything before it was walked. */
export function finishByHand(walk: Walk, t: number, price: number): void {
  if (!walk.exit) end(walk, 'manual', t, price);
}

/** A full hour lies in (from, to]: only then can funding have been settled. */
export const hasHour = (fromMs: number, toMs: number) => Math.floor(toMs / HOUR) * HOUR > fromMs;

const settledAt = (sample: FundingSample) => Math.round(sample.t / MIN) * MIN;

/**
 * Every settlement in (from, to] is among `rates`. With the coin's interval known: one for each of
 * its hours (Binance counts them from 00:00 UTC). With `hours` null, because the interval is unknown
 * or changed on the way: a settlement after `to` is there, and Binance publishes them in order.
 */
export function fundingComplete(rates: FundingSample[], fromMs: number, toMs: number, hours: number | null): boolean {
  if (!hasHour(fromMs, toMs)) return true;
  const settled = new Set(rates.map(settledAt));
  if (hours === null) return [...settled].some((t) => t > toMs);
  const every = hours * HOUR;
  for (let t = (Math.floor(fromMs / every) + 1) * every; t <= toMs; t += every) if (!settled.has(t)) return false;
  return true;
}

/** Funding paid by the side (negative = received) over (from, to], percent. Settlements count on their minute. */
export function fundingPaid(side: TradeSide, rates: FundingSample[], fromMs: number, toMs: number): number {
  let sum = 0;
  for (const sample of rates) {
    const settled = settledAt(sample);
    if (settled > fromMs && settled <= toMs) sum += sample.rate;
  }
  // Never −0.
  return dirOf(side) * sum || 0;
}

export const netPct = (side: TradeSide, entry: number, exit: number, fundingPct: number) => dirOf(side) * (exit / entry - 1) * 100 - JOURNAL.costPct - fundingPct;

export function tradeResult(trade: Pick<Trade, 'side' | 'entry' | 'btcEntry' | 'stopPct'>, exitPrice: number, btcExit: number, fundingPct: number): TradeResult {
  const net = netPct(trade.side, trade.entry, exitPrice, fundingPct);
  return { fundingPct, netPct: net, r: net / trade.stopPct, btcPct: dirOf(trade.side) * (btcExit / trade.btcEntry - 1) * 100 };
}

/** It has ended or may have, and data for its result is still missing: in no number, but counted. */
export const isPending = (trade: Pick<TradeView, 'exit' | 'result' | 'closeAskedAt' | 'voidAskedAt' | 'waiting' | 'void'>) =>
  trade.void === null && trade.result === null && (trade.exit !== null || trade.closeAskedAt !== null || trade.voidAskedAt !== null || trade.waiting !== null);

/** Neither ended nor void as far as is known. */
export const isOpen = (trade: Pick<TradeView, 'exit' | 'void'>) => trade.exit === null && trade.void === null;
