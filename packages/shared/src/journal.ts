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
  /** Part of the entry's or the closing minute was not watched, so a touch in it could be missed. */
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

/** A trade with everything known about it so far. */
export interface TradeView extends Trade {
  fast: FastContext;
  context: TradeContext | null;
  /** A manual close that is still being checked against the candles before it. */
  closeAskedAt: number | null;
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

/** Prices seen live inside one minute. `complete`: all of the part that matters was watched. */
export interface PriceRange {
  hi: number;
  lo: number;
  complete: boolean;
}

/** How far a trade has been followed. */
export interface Walk {
  readonly trade: Pick<Trade, 'side' | 'entry' | 'stop' | 'target' | 't'>;
  readonly endMs: number;
  /** Open time of the first candle not looked at yet. */
  nextMs: number;
  bestPct: number;
  worstPct: number;
  partial: boolean;
  last: { price: number; closeMs: number } | null;
  exit: TradeExit | null;
}

export const minuteOf = (ms: number) => Math.floor(ms / MIN) * MIN;

export function startWalk(trade: Walk['trade']): Walk {
  return { trade, endMs: trade.t + JOURNAL.holdMs, nextMs: minuteOf(trade.t) + MIN, bestPct: 0, worstPct: 0, partial: false, last: null, exit: null };
}

const movePct = (walk: Walk, price: number) => dirOf(walk.trade.side) * (price / walk.trade.entry - 1) * 100;
const beyondStop = (walk: Walk, price: number) => (walk.trade.side === 'long' ? price <= walk.trade.stop : price >= walk.trade.stop);
const beyondTarget = (walk: Walk, price: number) => walk.trade.target !== null && (walk.trade.side === 'long' ? price >= walk.trade.target : price <= walk.trade.target);

function end(walk: Walk, kind: TradeExit['kind'], t: number, price: number): void {
  const move = movePct(walk, price);
  walk.exit = { kind, t, price, bestPct: Math.max(walk.bestPct, move), worstPct: Math.min(walk.worstPct, move), partial: walk.partial };
}

/** One span of prices, stop first. `open`: the first price, for a gap through the stop. */
function step(walk: Walk, hi: number, lo: number, t: number, open?: number): boolean {
  const [good, bad] = walk.trade.side === 'long' ? [hi, lo] : [lo, hi];
  if (beyondStop(walk, bad)) {
    // The order inside the span is unknown: its favourable extreme is not counted.
    end(walk, 'stop', t, open !== undefined && beyondStop(walk, open) ? open : walk.trade.stop);
    return true;
  }
  walk.worstPct = Math.min(walk.worstPct, movePct(walk, bad));
  if (beyondTarget(walk, good)) {
    end(walk, 'target', t, walk.trade.target!);
    return true;
  }
  walk.bestPct = Math.max(walk.bestPct, movePct(walk, good));
  return false;
}

/** The minute of the entry (or the last one before a manual close), from prices seen live. `t`: when a touch counts as exit. */
export function walkRange(walk: Walk, range: PriceRange, t: number): void {
  if (walk.exit) return;
  if (!range.complete) walk.partial = true;
  step(walk, range.hi, range.lo, t);
}

/**
 * Closed 1m candles in time order. Candles already looked at are skipped, and the first one that
 * ends after the 24 h closes the trade.
 */
export function walkBars(walk: Walk, bars: Candle[]): void {
  for (const bar of bars) {
    if (walk.exit) return;
    const openMs = bar.t * 1000;
    if (openMs < walk.nextMs) continue;
    if (openMs + MIN > walk.endMs) return finishByTime(walk);
    walk.nextMs = openMs + MIN;
    // The last millisecond of the candle, so a settlement at the next full hour is not counted.
    if (step(walk, bar.h, bar.l, openMs + MIN - 1, bar.o)) return;
    walk.last = { price: bar.c, closeMs: openMs + MIN };
  }
}

/** A coin without candles for this long before the end of the 24 h was delisted. */
const DELISTED_GAP_MS = 5 * MIN;

/** The 24 h are over and every candle inside them was walked: out at the last price. */
export function finishByTime(walk: Walk): void {
  if (walk.exit) return;
  const last = walk.last ?? { price: walk.trade.entry, closeMs: walk.nextMs };
  const gone = last.closeMs < minuteOf(walk.endMs) - DELISTED_GAP_MS;
  end(walk, gone ? 'delisted' : 'time', gone ? last.closeMs - 1 : walk.endMs, last.price);
}

/** Closed by hand at a live price, after everything before it was walked. */
export function finishByHand(walk: Walk, t: number, price: number): void {
  if (!walk.exit) end(walk, 'manual', t, price);
}

/** A full hour lies in (from, to]: only then can funding have been settled. */
export const hasHour = (fromMs: number, toMs: number) => Math.floor(toMs / HOUR) * HOUR > fromMs;

/** Funding paid by the side (negative = received) over (from, to], percent. Settlements count on their minute. */
export function fundingPaid(side: TradeSide, rates: FundingSample[], fromMs: number, toMs: number): number {
  let sum = 0;
  for (const { t, rate } of rates) {
    const settled = Math.round(t / MIN) * MIN;
    if (settled > fromMs && settled <= toMs) sum += rate;
  }
  // Never −0.
  return dirOf(side) * sum || 0;
}

export const netPct = (side: TradeSide, entry: number, exit: number, fundingPct: number) => dirOf(side) * (exit / entry - 1) * 100 - JOURNAL.costPct - fundingPct;

export function tradeResult(trade: Pick<Trade, 'side' | 'entry' | 'btcEntry' | 'stopPct'>, exitPrice: number, btcExit: number, fundingPct: number): TradeResult {
  const net = netPct(trade.side, trade.entry, exitPrice, fundingPct);
  return { fundingPct, netPct: net, r: net / trade.stopPct, btcPct: dirOf(trade.side) * (btcExit / trade.btcEntry - 1) * 100 };
}

/** Holds the coin's one place within real or paper. */
export const isOpen = (trade: Pick<TradeView, 'exit' | 'void'>) => trade.exit === null && trade.void === null;
